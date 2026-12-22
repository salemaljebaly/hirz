package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	data "github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/ephemeral"
	short "github.com/hashicorp/terraform-plugin-framework/ephemeral/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/salemaljebaly/hirz/terraform/internal/api"
)

type valuesModel struct {
	Project     types.String `tfsdk:"project"`
	Environment types.String `tfsdk:"environment"`
	Path        types.String `tfsdk:"path"`
	Values      types.Map    `tfsdk:"values"`
}

func placeOf(project, environment, path types.String) api.Place {
	at := api.Place{Project: project.ValueString(), Environment: environment.ValueString(), Path: path.ValueString()}
	if at.Path == "" {
		at.Path = "/"
	}
	return at
}

const (
	aboutProject     = "The slug or id of the project."
	aboutEnvironment = "The slug of the environment."
	aboutPath        = "The folder. `/` when not given."
	aboutValues      = "Every secret of the folder by its name, with imports and references filled in."
)

func (m *valuesModel) fill(ctx context.Context, client *api.Client) error {
	values, err := client.Secrets(ctx, placeOf(m.Project, m.Environment, m.Path))
	if err != nil {
		return err
	}
	texts := map[string]types.String{}
	for name, value := range values {
		texts[name] = types.StringValue(value)
	}
	m.Values, _ = types.MapValueFrom(ctx, types.StringType, texts)
	return nil
}

// The values of a folder that are never written to a plan or a state file.
type secretsEphemeral struct{ connected }

func newSecretsEphemeral() ephemeral.EphemeralResource { return &secretsEphemeral{} }

func (e *secretsEphemeral) Configure(_ context.Context, in ephemeral.ConfigureRequest, out *ephemeral.ConfigureResponse) {
	e.take(in.ProviderData, &out.Diagnostics)
}

func (*secretsEphemeral) Metadata(_ context.Context, _ ephemeral.MetadataRequest, out *ephemeral.MetadataResponse) {
	out.TypeName = "hirz_secrets"
}

func (*secretsEphemeral) Schema(_ context.Context, _ ephemeral.SchemaRequest, out *ephemeral.SchemaResponse) {
	out.Schema = short.Schema{
		MarkdownDescription: "Every secret of a folder. The values are in no plan and in no state file.",
		Attributes: map[string]short.Attribute{
			"project":     short.StringAttribute{Required: true, MarkdownDescription: aboutProject},
			"environment": short.StringAttribute{Required: true, MarkdownDescription: aboutEnvironment},
			"path":        short.StringAttribute{Optional: true, MarkdownDescription: aboutPath},
			"values": short.MapAttribute{
				Computed: true, Sensitive: true, ElementType: types.StringType, MarkdownDescription: aboutValues,
			},
		},
	}
}

func (e *secretsEphemeral) Open(ctx context.Context, in ephemeral.OpenRequest, out *ephemeral.OpenResponse) {
	var model valuesModel
	if out.Diagnostics.Append(in.Config.Get(ctx, &model)...); out.Diagnostics.HasError() {
		return
	}
	if err := model.fill(ctx, e.client); err != nil {
		out.Diagnostics.AddError("The secrets cannot be read", err.Error())
		return
	}
	out.Diagnostics.Append(out.Result.Set(ctx, &model)...)
}

type secretEphemeral struct{ connected }

func newSecretEphemeral() ephemeral.EphemeralResource { return &secretEphemeral{} }

func (e *secretEphemeral) Configure(_ context.Context, in ephemeral.ConfigureRequest, out *ephemeral.ConfigureResponse) {
	e.take(in.ProviderData, &out.Diagnostics)
}

func (*secretEphemeral) Metadata(_ context.Context, _ ephemeral.MetadataRequest, out *ephemeral.MetadataResponse) {
	out.TypeName = "hirz_secret"
}

func (*secretEphemeral) Schema(_ context.Context, _ ephemeral.SchemaRequest, out *ephemeral.SchemaResponse) {
	out.Schema = short.Schema{
		MarkdownDescription: "One secret. The value is in no plan and in no state file.",
		Attributes: map[string]short.Attribute{
			"project":     short.StringAttribute{Required: true, MarkdownDescription: aboutProject},
			"environment": short.StringAttribute{Required: true, MarkdownDescription: aboutEnvironment},
			"path":        short.StringAttribute{Optional: true, MarkdownDescription: aboutPath},
			"name":        short.StringAttribute{Required: true, MarkdownDescription: "The name of the secret."},
			"value":       short.StringAttribute{Computed: true, Sensitive: true, MarkdownDescription: "Its value, with references filled in."},
			"version":     short.Int64Attribute{Computed: true, MarkdownDescription: "Which version of the secret this is."},
		},
	}
}

func (e *secretEphemeral) Open(ctx context.Context, in ephemeral.OpenRequest, out *ephemeral.OpenResponse) {
	var model struct {
		Project     types.String `tfsdk:"project"`
		Environment types.String `tfsdk:"environment"`
		Path        types.String `tfsdk:"path"`
		Name        types.String `tfsdk:"name"`
		Value       types.String `tfsdk:"value"`
		Version     types.Int64  `tfsdk:"version"`
	}
	if out.Diagnostics.Append(in.Config.Get(ctx, &model)...); out.Diagnostics.HasError() {
		return
	}
	found, err := e.client.Secret(ctx, placeOf(model.Project, model.Environment, model.Path), model.Name.ValueString(), true)
	if err != nil {
		out.Diagnostics.AddError("The secret cannot be read", err.Error())
		return
	}
	if found.Value == nil {
		out.Diagnostics.AddError("The secret cannot be read", "This identity may see that it is there, but not its value.")
		return
	}
	model.Value = types.StringValue(*found.Value)
	model.Version = types.Int64Value(found.Version)
	out.Diagnostics.Append(out.Result.Set(ctx, &model)...)
}

type secretsData struct{ connected }

func newSecretsData() datasource.DataSource { return &secretsData{} }

func (d *secretsData) Configure(_ context.Context, in datasource.ConfigureRequest, out *datasource.ConfigureResponse) {
	d.take(in.ProviderData, &out.Diagnostics)
}

func (*secretsData) Metadata(_ context.Context, _ datasource.MetadataRequest, out *datasource.MetadataResponse) {
	out.TypeName = "hirz_secrets"
}

func (*secretsData) Schema(_ context.Context, _ datasource.SchemaRequest, out *datasource.SchemaResponse) {
	out.Schema = data.Schema{
		MarkdownDescription: "Every secret of a folder. **The values are written to the state file.** " +
			"Use the ephemeral resource of the same name wherever your version knows it.",
		Attributes: map[string]data.Attribute{
			"project":     data.StringAttribute{Required: true, MarkdownDescription: aboutProject},
			"environment": data.StringAttribute{Required: true, MarkdownDescription: aboutEnvironment},
			"path":        data.StringAttribute{Optional: true, MarkdownDescription: aboutPath},
			"values": data.MapAttribute{
				Computed: true, Sensitive: true, ElementType: types.StringType, MarkdownDescription: aboutValues,
			},
		},
	}
}

func (d *secretsData) Read(ctx context.Context, in datasource.ReadRequest, out *datasource.ReadResponse) {
	var model valuesModel
	if out.Diagnostics.Append(in.Config.Get(ctx, &model)...); out.Diagnostics.HasError() {
		return
	}
	if err := model.fill(ctx, d.client); err != nil {
		out.Diagnostics.AddError("The secrets cannot be read", err.Error())
		return
	}
	out.Diagnostics.Append(out.State.Set(ctx, &model)...)
}

type projectData struct{ connected }

func newProjectData() datasource.DataSource { return &projectData{} }

func (d *projectData) Configure(_ context.Context, in datasource.ConfigureRequest, out *datasource.ConfigureResponse) {
	d.take(in.ProviderData, &out.Diagnostics)
}

func (*projectData) Metadata(_ context.Context, _ datasource.MetadataRequest, out *datasource.MetadataResponse) {
	out.TypeName = "hirz_project"
}

func (*projectData) Schema(_ context.Context, _ datasource.SchemaRequest, out *datasource.SchemaResponse) {
	out.Schema = data.Schema{
		MarkdownDescription: "A project that is already there.",
		Attributes: map[string]data.Attribute{
			"slug":        data.StringAttribute{Required: true, MarkdownDescription: aboutProject},
			"id":          data.StringAttribute{Computed: true, MarkdownDescription: "Its id."},
			"name":        data.StringAttribute{Computed: true, MarkdownDescription: "Its name."},
			"description": data.StringAttribute{Computed: true, MarkdownDescription: "What it is for."},
			"environments": data.ListAttribute{
				Computed: true, ElementType: types.StringType, MarkdownDescription: "The slugs of its environments, in order.",
			},
		},
	}
}

func (d *projectData) Read(ctx context.Context, in datasource.ReadRequest, out *datasource.ReadResponse) {
	var model struct {
		Slug         types.String `tfsdk:"slug"`
		ID           types.String `tfsdk:"id"`
		Name         types.String `tfsdk:"name"`
		Description  types.String `tfsdk:"description"`
		Environments []string     `tfsdk:"environments"`
	}
	if out.Diagnostics.Append(in.Config.Get(ctx, &model)...); out.Diagnostics.HasError() {
		return
	}
	found, err := d.client.Project(ctx, model.Slug.ValueString())
	if err != nil {
		out.Diagnostics.AddError("The project cannot be read", err.Error())
		return
	}
	model.ID = types.StringValue(found.ID)
	model.Name = types.StringValue(found.Name)
	model.Description = types.StringValue(found.Description)
	for _, one := range found.Environments {
		model.Environments = append(model.Environments, one.Slug)
	}
	out.Diagnostics.Append(out.State.Set(ctx, &model)...)
}
