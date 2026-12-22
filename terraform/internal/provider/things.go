package provider

import (
	"context"
	"net/http"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/salemaljebaly/hirz/terraform/internal/api"
)

var (
	keeps    = []planmodifier.String{stringplanmodifier.UseStateForUnknown()}
	replaces = []planmodifier.String{stringplanmodifier.RequiresReplace()}
)

func idOf(what string) schema.StringAttribute {
	return schema.StringAttribute{Computed: true, PlanModifiers: keeps, MarkdownDescription: "The id of the " + what + "."}
}

// split reads the name by which something is imported, such as `shop/prod`.
func split(in resource.ImportStateRequest, out *resource.ImportStateResponse, parts int, like string) []string {
	found := strings.SplitN(in.ID, "/", parts)
	if len(found) != parts {
		out.Diagnostics.AddError("This cannot be imported", "Name it like "+like+".")
		return nil
	}
	return found
}

type project struct{ connected }

func newProject() resource.Resource { return &project{} }

type projectModel struct {
	ID          types.String `tfsdk:"id"`
	Name        types.String `tfsdk:"name"`
	Slug        types.String `tfsdk:"slug"`
	Description types.String `tfsdk:"description"`
	Protected   types.Bool   `tfsdk:"deletion_protected"`
}

func (*project) Metadata(_ context.Context, _ resource.MetadataRequest, out *resource.MetadataResponse) {
	out.TypeName = "hirz_project"
}

func (*project) Schema(_ context.Context, _ resource.SchemaRequest, out *resource.SchemaResponse) {
	out.Schema = schema.Schema{
		MarkdownDescription: "A project. It starts with the environments `dev`, `staging` and `prod`. Import it with its slug.",
		Attributes: map[string]schema.Attribute{
			"id":   idOf("project"),
			"name": schema.StringAttribute{Required: true, MarkdownDescription: "Its name."},
			"slug": schema.StringAttribute{
				Optional: true, Computed: true, PlanModifiers: keeps,
				MarkdownDescription: "Its name in addresses. Made from the name when not given.",
			},
			"description": schema.StringAttribute{
				Optional: true, Computed: true, Default: stringdefault.StaticString(""), MarkdownDescription: "What it is for.",
			},
			"deletion_protected": schema.BoolAttribute{
				Optional: true, Computed: true, Default: booldefault.StaticBool(false),
				MarkdownDescription: "While this is true nobody can delete the project, this provider neither.",
			},
		},
	}
}

func (m *projectModel) take(found *api.Project) {
	m.ID = types.StringValue(found.ID)
	m.Name = types.StringValue(found.Name)
	m.Slug = types.StringValue(found.Slug)
	m.Description = types.StringValue(found.Description)
	m.Protected = types.BoolValue(found.DeletionProtected)
}

func (r *project) Create(ctx context.Context, in resource.CreateRequest, out *resource.CreateResponse) {
	var plan projectModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	body := map[string]any{"name": plan.Name.ValueString(), "description": plan.Description.ValueString()}
	if !plan.Slug.IsUnknown() {
		body["slug"] = plan.Slug.ValueString()
	}
	protected := plan.Protected.ValueBool()
	made := &api.Project{}
	if err := r.client.Call(ctx, http.MethodPost, api.Path("projects"), body, made); err != nil {
		out.Diagnostics.AddError("The project was not made", err.Error())
		return
	}
	plan.take(made)
	out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
	if !protected {
		return
	}
	if err := r.client.Call(ctx, http.MethodPatch, api.Path("projects", made.ID), map[string]any{"deletionProtected": true}, made); err != nil {
		out.Diagnostics.AddError("The project was made, but not protected", err.Error())
		return
	}
	plan.take(made)
	out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
}

func (r *project) Read(ctx context.Context, in resource.ReadRequest, out *resource.ReadResponse) {
	var state projectModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	found, err := r.client.Project(ctx, state.ID.ValueString())
	if api.Gone(err) {
		out.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		out.Diagnostics.AddError("The project cannot be read", err.Error())
		return
	}
	state.take(found)
	out.Diagnostics.Append(out.State.Set(ctx, &state)...)
}

func (r *project) Update(ctx context.Context, in resource.UpdateRequest, out *resource.UpdateResponse) {
	var plan projectModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	body := map[string]any{
		"name": plan.Name.ValueString(), "slug": plan.Slug.ValueString(),
		"description": plan.Description.ValueString(), "deletionProtected": plan.Protected.ValueBool(),
	}
	changed := &api.Project{}
	if err := r.client.Call(ctx, http.MethodPatch, api.Path("projects", plan.ID.ValueString()), body, changed); err != nil {
		out.Diagnostics.AddError("The project was not changed", err.Error())
		return
	}
	plan.take(changed)
	out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
}

func (r *project) Delete(ctx context.Context, in resource.DeleteRequest, out *resource.DeleteResponse) {
	var state projectModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	if err := r.client.Call(ctx, http.MethodDelete, api.Path("projects", state.ID.ValueString()), nil, nil); err != nil && !api.Gone(err) {
		out.Diagnostics.AddError("The project was not deleted", err.Error())
	}
}

func (r *project) ImportState(ctx context.Context, in resource.ImportStateRequest, out *resource.ImportStateResponse) {
	out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root("id"), in.ID)...)
}

type environment struct{ connected }

func newEnvironment() resource.Resource { return &environment{} }

type environmentModel struct {
	ID      types.String `tfsdk:"id"`
	Project types.String `tfsdk:"project"`
	Name    types.String `tfsdk:"name"`
	Slug    types.String `tfsdk:"slug"`
}

func (*environment) Metadata(_ context.Context, _ resource.MetadataRequest, out *resource.MetadataResponse) {
	out.TypeName = "hirz_environment"
}

func (*environment) Schema(_ context.Context, _ resource.SchemaRequest, out *resource.SchemaResponse) {
	out.Schema = schema.Schema{
		MarkdownDescription: "An environment of a project. Import it as `project/environment`.",
		Attributes: map[string]schema.Attribute{
			"id":      idOf("environment"),
			"project": schema.StringAttribute{Required: true, PlanModifiers: replaces, MarkdownDescription: aboutProject},
			"name":    schema.StringAttribute{Required: true, MarkdownDescription: "Its name."},
			"slug": schema.StringAttribute{
				Optional: true, Computed: true, PlanModifiers: keeps,
				MarkdownDescription: "Its name in addresses. Made from the name when not given.",
			},
		},
	}
}

func (m *environmentModel) take(found api.Environment) {
	m.ID = types.StringValue(found.ID)
	m.Name = types.StringValue(found.Name)
	m.Slug = types.StringValue(found.Slug)
}

func (r *environment) Create(ctx context.Context, in resource.CreateRequest, out *resource.CreateResponse) {
	var plan environmentModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	body := map[string]any{"name": plan.Name.ValueString()}
	if !plan.Slug.IsUnknown() {
		body["slug"] = plan.Slug.ValueString()
	}
	var made api.Environment
	if err := r.client.Call(ctx, http.MethodPost, api.Path("projects", plan.Project.ValueString(), "environments"), body, &made); err != nil {
		out.Diagnostics.AddError("The environment was not made", err.Error())
		return
	}
	plan.take(made)
	out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
}

func (r *environment) Read(ctx context.Context, in resource.ReadRequest, out *resource.ReadResponse) {
	var state environmentModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	found, err := r.client.Project(ctx, state.Project.ValueString())
	if err != nil && !api.Gone(err) {
		out.Diagnostics.AddError("The environment cannot be read", err.Error())
		return
	}
	if err == nil {
		for _, one := range found.Environments {
			if one.ID == state.ID.ValueString() || (state.ID.IsNull() && one.Slug == state.Slug.ValueString()) {
				state.take(one)
				out.Diagnostics.Append(out.State.Set(ctx, &state)...)
				return
			}
		}
	}
	out.State.RemoveResource(ctx)
}

func (r *environment) Update(ctx context.Context, in resource.UpdateRequest, out *resource.UpdateResponse) {
	var plan environmentModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	body := map[string]any{"name": plan.Name.ValueString(), "slug": plan.Slug.ValueString()}
	var changed api.Environment
	at := api.Path("projects", plan.Project.ValueString(), "environments", plan.ID.ValueString())
	if err := r.client.Call(ctx, http.MethodPatch, at, body, &changed); err != nil {
		out.Diagnostics.AddError("The environment was not changed", err.Error())
		return
	}
	plan.take(changed)
	out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
}

func (r *environment) Delete(ctx context.Context, in resource.DeleteRequest, out *resource.DeleteResponse) {
	var state environmentModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	at := api.Path("projects", state.Project.ValueString(), "environments", state.ID.ValueString())
	if err := r.client.Call(ctx, http.MethodDelete, at, nil, nil); err != nil && !api.Gone(err) {
		out.Diagnostics.AddError("The environment was not deleted", err.Error())
	}
}

func (r *environment) ImportState(ctx context.Context, in resource.ImportStateRequest, out *resource.ImportStateResponse) {
	if parts := split(in, out, 2, "shop/qa"); parts != nil {
		out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root("project"), parts[0])...)
		out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root("slug"), parts[1])...)
	}
}
