package provider

import (
	"context"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/int64validator"
	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/salemaljebaly/hirz/terraform/internal/api"
)

type secret struct{ connected }

func newSecret() resource.Resource { return &secret{} }

type secretModel struct {
	ID          types.String `tfsdk:"id"`
	Project     types.String `tfsdk:"project"`
	Environment types.String `tfsdk:"environment"`
	Path        types.String `tfsdk:"path"`
	Name        types.String `tfsdk:"name"`
	Value       types.String `tfsdk:"value"`
	ValueWO     types.String `tfsdk:"value_wo"`
	ValueWOVer  types.Int64  `tfsdk:"value_wo_version"`
	Comment     types.String `tfsdk:"comment"`
	Version     types.Int64  `tfsdk:"version"`
}

const commit = "From Terraform"

func (*secret) Metadata(_ context.Context, _ resource.MetadataRequest, out *resource.MetadataResponse) {
	out.TypeName = "hirz_secret"
}

func (*secret) Schema(_ context.Context, _ resource.SchemaRequest, out *resource.SchemaResponse) {
	fixed := func(about string) schema.StringAttribute {
		return schema.StringAttribute{Required: true, PlanModifiers: replaces, MarkdownDescription: about}
	}
	out.Schema = schema.Schema{
		MarkdownDescription: "One secret. With `value_wo` its value is in no plan and in no state file. " +
			"Import it as `project/environment/folder/NAME`.",
		Attributes: map[string]schema.Attribute{
			"id":          idOf("secret"),
			"project":     fixed(aboutProject),
			"environment": fixed(aboutEnvironment),
			"path": schema.StringAttribute{
				Optional: true, Computed: true, Default: stringdefault.StaticString("/"), PlanModifiers: replaces,
				MarkdownDescription: aboutPath,
			},
			"name": fixed("The name of the secret."),
			"value": schema.StringAttribute{
				Optional: true, Sensitive: true, MarkdownDescription: "Its value. **It is written to the state file.**",
				Validators: []validator.String{
					stringvalidator.ExactlyOneOf(path.MatchRoot("value"), path.MatchRoot("value_wo")),
				},
			},
			"value_wo": schema.StringAttribute{
				Optional: true, Sensitive: true, WriteOnly: true,
				MarkdownDescription: "Its value, which is only sent and never kept. It is sent again when `value_wo_version` changes, " +
					"or when somebody else changed the secret.",
				Validators: []validator.String{stringvalidator.AlsoRequires(path.MatchRoot("value_wo_version"))},
			},
			"value_wo_version": schema.Int64Attribute{
				Optional: true, MarkdownDescription: "Any number. Raise it to send `value_wo` again.",
				Validators: []validator.Int64{int64validator.AlsoRequires(path.MatchRoot("value_wo"))},
			},
			"comment": schema.StringAttribute{
				Optional: true, Computed: true, Default: stringdefault.StaticString(""), MarkdownDescription: "A note for people.",
			},
			"version": schema.Int64Attribute{Computed: true, MarkdownDescription: "Which version of the secret this is."},
		},
	}
}

func (m *secretModel) place() api.Place { return placeOf(m.Project, m.Environment, m.Path) }

// write sends the plan and then takes over what the server made of it. seen is the version that the plan was made from.
func (r *secret) write(ctx context.Context, plan *secretModel, wanted types.String, seen int64, out *diag.Diagnostics) {
	name := plan.Name.ValueString()
	body := map[string]any{"name": name, "comment": plan.Comment.ValueString(), "version": seen}
	if !wanted.IsNull() {
		body["value"] = wanted.ValueString()
	}
	_, request, err := r.client.Write(ctx, plan.place(), commit, body)
	if err != nil {
		out.AddError(name+" was not written", err.Error())
		return
	}
	if request != "" {
		out.AddError(name+" waits for an approval", "Somebody has to approve the request "+request+". Apply again after that.")
		return
	}
	found, err := r.client.Secret(ctx, plan.place(), name, false)
	if err != nil {
		out.AddError(name+" was written, but cannot be read", err.Error())
		return
	}
	plan.ID = types.StringValue(found.ID)
	plan.Version = types.Int64Value(found.Version)
}

func (r *secret) Create(ctx context.Context, in resource.CreateRequest, out *resource.CreateResponse) {
	var plan, config secretModel
	out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...)
	if out.Diagnostics.Append(in.Config.Get(ctx, &config)...); out.Diagnostics.HasError() {
		return
	}
	wanted := config.Value
	if wanted.IsNull() {
		wanted = config.ValueWO
	}
	// 0 means that it must not be there yet. What somebody else made is imported, never written over.
	r.write(ctx, &plan, wanted, 0, &out.Diagnostics)
	if !out.Diagnostics.HasError() {
		out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
	}
}

func (r *secret) Read(ctx context.Context, in resource.ReadRequest, out *resource.ReadResponse) {
	var state secretModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	found, err := r.client.Secret(ctx, state.place(), state.Name.ValueString(), false)
	if api.Gone(err) {
		out.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		out.Diagnostics.AddError(state.Name.ValueString()+" cannot be read", err.Error())
		return
	}
	if found.Value == nil {
		out.Diagnostics.AddError(state.Name.ValueString()+" cannot be read", "This identity may see that it is there, but not its value.")
		return
	}
	if state.ValueWOVer.IsNull() {
		state.Value = types.StringPointerValue(found.Value)
	} else if found.Version != state.Version.ValueInt64() {
		// Somebody else changed it. Forgetting which value was sent makes the next plan send it again.
		state.ValueWOVer = types.Int64Null()
	}
	state.ID = types.StringValue(found.ID)
	state.Version = types.Int64Value(found.Version)
	state.Comment = types.StringPointerValue(found.Comment)
	out.Diagnostics.Append(out.State.Set(ctx, &state)...)
}

func (r *secret) Update(ctx context.Context, in resource.UpdateRequest, out *resource.UpdateResponse) {
	var plan, state, config secretModel
	out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...)
	out.Diagnostics.Append(in.State.Get(ctx, &state)...)
	if out.Diagnostics.Append(in.Config.Get(ctx, &config)...); out.Diagnostics.HasError() {
		return
	}
	wanted := types.StringNull()
	if !config.Value.IsNull() && !config.Value.Equal(state.Value) {
		wanted = config.Value
	}
	if !config.ValueWO.IsNull() && !plan.ValueWOVer.Equal(state.ValueWOVer) {
		wanted = config.ValueWO
	}
	r.write(ctx, &plan, wanted, state.Version.ValueInt64(), &out.Diagnostics)
	if !out.Diagnostics.HasError() {
		out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
	}
}

func (r *secret) Delete(ctx context.Context, in resource.DeleteRequest, out *resource.DeleteResponse) {
	var state secretModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	name := state.Name.ValueString()
	request, err := r.client.Delete(ctx, state.place(), commit, name)
	if err != nil && !api.Gone(err) {
		out.Diagnostics.AddError(name+" was not deleted", err.Error())
	} else if request != "" {
		out.Diagnostics.AddError(name+" waits for an approval", "Somebody has to approve the request "+request+". Apply again after that.")
	}
}

func (r *secret) ImportState(ctx context.Context, in resource.ImportStateRequest, out *resource.ImportStateResponse) {
	parts := split(in, out, 3, "shop/prod/api/db/PASSWORD")
	if parts == nil {
		return
	}
	folder, name := "/", parts[2]
	if at := strings.LastIndex(parts[2], "/"); at >= 0 {
		folder, name = "/"+strings.Trim(parts[2][:at], "/"), parts[2][at+1:]
	}
	for attribute, value := range map[string]string{
		"project": parts[0], "environment": parts[1], "path": folder, "name": name,
	} {
		out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root(attribute), value)...)
	}
}
