package provider

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64default"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/salemaljebaly/hirz/terraform/internal/api"
)

type machine struct{ connected }

func newMachine() resource.Resource { return &machine{} }

type machineModel struct {
	ID   types.String `tfsdk:"id"`
	Name types.String `tfsdk:"name"`
	Role types.String `tfsdk:"role"`
}

func (*machine) Metadata(_ context.Context, _ resource.MetadataRequest, out *resource.MetadataResponse) {
	out.TypeName = "hirz_machine"
}

func (*machine) Schema(_ context.Context, _ resource.SchemaRequest, out *resource.SchemaResponse) {
	out.Schema = schema.Schema{
		MarkdownDescription: "A machine identity: a program that signs in by itself. Import it with its id.",
		Attributes: map[string]schema.Attribute{
			"id":   idOf("machine identity"),
			"name": schema.StringAttribute{Required: true, MarkdownDescription: "Its name."},
			"role": schema.StringAttribute{
				Optional: true, Computed: true, Default: stringdefault.StaticString("none"),
				MarkdownDescription: "What it may do in the whole organisation. `none` is right for most: give it access to projects instead.",
			},
		},
	}
}

func (m *machineModel) take(found *api.Machine) {
	m.ID, m.Name, m.Role = types.StringValue(found.ID), types.StringValue(found.Name), types.StringValue(found.Role)
}

func (r *machine) send(ctx context.Context, method, at string, model *machineModel, out *diag.Diagnostics) bool {
	body := map[string]any{"name": model.Name.ValueString(), "role": model.Role.ValueString()}
	found := &api.Machine{}
	if err := r.client.Call(ctx, method, at, body, found); err != nil {
		out.AddError("The machine identity was not written", err.Error())
		return false
	}
	model.take(found)
	return true
}

func (r *machine) Create(ctx context.Context, in resource.CreateRequest, out *resource.CreateResponse) {
	var plan machineModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	if r.send(ctx, http.MethodPost, api.Path("machines"), &plan, &out.Diagnostics) {
		out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
	}
}

func (r *machine) Read(ctx context.Context, in resource.ReadRequest, out *resource.ReadResponse) {
	var state machineModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	found := &api.Machine{}
	err := r.client.Call(ctx, http.MethodGet, api.Path("machines", state.ID.ValueString()), nil, found)
	if api.Gone(err) {
		out.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		out.Diagnostics.AddError("The machine identity cannot be read", err.Error())
		return
	}
	state.take(found)
	out.Diagnostics.Append(out.State.Set(ctx, &state)...)
}

func (r *machine) Update(ctx context.Context, in resource.UpdateRequest, out *resource.UpdateResponse) {
	var plan machineModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	if r.send(ctx, http.MethodPatch, api.Path("machines", plan.ID.ValueString()), &plan, &out.Diagnostics) {
		out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
	}
}

func (r *machine) Delete(ctx context.Context, in resource.DeleteRequest, out *resource.DeleteResponse) {
	var state machineModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	if err := r.client.Call(ctx, http.MethodDelete, api.Path("machines", state.ID.ValueString()), nil, nil); err != nil && !api.Gone(err) {
		out.Diagnostics.AddError("The machine identity was not deleted", err.Error())
	}
}

func (r *machine) ImportState(ctx context.Context, in resource.ImportStateRequest, out *resource.ImportStateResponse) {
	out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root("id"), in.ID)...)
}

type machineSignIn struct{ connected }

func newMachineSignIn() resource.Resource { return &machineSignIn{} }

type signInModel struct {
	ID       types.String `tfsdk:"id"`
	Machine  types.String `tfsdk:"machine"`
	Kind     types.String `tfsdk:"kind"`
	Settings types.String `tfsdk:"settings"`
	Networks types.List   `tfsdk:"networks"`
	Seconds  types.Int64  `tfsdk:"token_seconds"`
}

func (*machineSignIn) Metadata(_ context.Context, _ resource.MetadataRequest, out *resource.MetadataResponse) {
	out.TypeName = "hirz_machine_sign_in"
}

func (*machineSignIn) Schema(_ context.Context, _ resource.SchemaRequest, out *resource.SchemaResponse) {
	out.Schema = schema.Schema{
		MarkdownDescription: "One way for a machine identity to sign in, such as `oidc` or `kubernetes`. Import it as `machine/kind`.",
		Attributes: map[string]schema.Attribute{
			"id":      schema.StringAttribute{Computed: true, PlanModifiers: keeps, MarkdownDescription: "`machine/kind`."},
			"machine": schema.StringAttribute{Required: true, PlanModifiers: replaces, MarkdownDescription: "The id of the machine identity."},
			"kind":    schema.StringAttribute{Required: true, PlanModifiers: replaces, MarkdownDescription: "How it signs in."},
			"settings": schema.StringAttribute{
				Optional: true, Computed: true, Default: stringdefault.StaticString("{}"),
				MarkdownDescription: "The settings of this way as JSON, best written with `jsonencode`. They are the same as in the API.",
			},
			"networks": schema.ListAttribute{
				Optional: true, ElementType: types.StringType, MarkdownDescription: "Only from these networks. Anywhere when not given.",
			},
			"token_seconds": schema.Int64Attribute{
				Optional: true, Computed: true, Default: int64default.StaticInt64(3600), MarkdownDescription: "How long a token works.",
			},
		},
	}
}

func (r *machineSignIn) write(ctx context.Context, plan *signInModel, out *diag.Diagnostics) bool {
	settings := map[string]any{}
	if err := json.Unmarshal([]byte(plan.Settings.ValueString()), &settings); err != nil {
		out.AddAttributeError(path.Root("settings"), "This is no JSON object", err.Error())
		return false
	}
	networks := []string{}
	if !plan.Networks.IsNull() {
		out.Append(plan.Networks.ElementsAs(ctx, &networks, false)...)
	}
	body := map[string]any{"settings": settings, "networks": networks, "tokenSeconds": plan.Seconds.ValueInt64()}
	at := api.Path("machines", plan.Machine.ValueString(), "methods", plan.Kind.ValueString())
	if err := r.client.Call(ctx, http.MethodPut, at, body, nil); err != nil {
		out.AddError("The way to sign in was not written", err.Error())
		return false
	}
	plan.ID = types.StringValue(plan.Machine.ValueString() + "/" + plan.Kind.ValueString())
	return true
}

func (r *machineSignIn) Create(ctx context.Context, in resource.CreateRequest, out *resource.CreateResponse) {
	var plan signInModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	if r.write(ctx, &plan, &out.Diagnostics) {
		out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
	}
}

func (r *machineSignIn) Update(ctx context.Context, in resource.UpdateRequest, out *resource.UpdateResponse) {
	var plan signInModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	if r.write(ctx, &plan, &out.Diagnostics) {
		out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
	}
}

// same tells whether the server still holds what was written. It adds settings of its own and hides secret ones.
func same(written string, there map[string]any) bool {
	mine := map[string]any{}
	if json.Unmarshal([]byte(written), &mine) != nil {
		return false
	}
	for name, value := range mine {
		if found, known := there[name]; known && !reflect.DeepEqual(found, value) {
			return false
		}
	}
	return true
}

func (r *machineSignIn) Read(ctx context.Context, in resource.ReadRequest, out *resource.ReadResponse) {
	var state signInModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	found := &api.Machine{}
	err := r.client.Call(ctx, http.MethodGet, api.Path("machines", state.Machine.ValueString()), nil, found)
	if err != nil && !api.Gone(err) {
		out.Diagnostics.AddError("The way to sign in cannot be read", err.Error())
		return
	}
	if err == nil {
		for _, one := range found.SignIn {
			if one.Kind != state.Kind.ValueString() {
				continue
			}
			if state.Settings.IsNull() || !same(state.Settings.ValueString(), one.Settings) {
				text, _ := json.Marshal(one.Settings)
				state.Settings = types.StringValue(string(text))
			}
			if len(one.Networks) > 0 || !state.Networks.IsNull() {
				state.Networks, _ = types.ListValueFrom(ctx, types.StringType, one.Networks)
			}
			state.ID = types.StringValue(found.ID + "/" + one.Kind)
			state.Seconds = types.Int64Value(one.TokenSeconds)
			out.Diagnostics.Append(out.State.Set(ctx, &state)...)
			return
		}
	}
	out.State.RemoveResource(ctx)
}

func (r *machineSignIn) Delete(ctx context.Context, in resource.DeleteRequest, out *resource.DeleteResponse) {
	var state signInModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	at := api.Path("machines", state.Machine.ValueString(), "methods", state.Kind.ValueString())
	if err := r.client.Call(ctx, http.MethodDelete, at, nil, nil); err != nil && !api.Gone(err) {
		out.Diagnostics.AddError("The way to sign in was not taken away", err.Error())
	}
}

func (r *machineSignIn) ImportState(ctx context.Context, in resource.ImportStateRequest, out *resource.ImportStateResponse) {
	if parts := split(in, out, 2, "0199…/oidc"); parts != nil {
		out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root("machine"), parts[0])...)
		out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root("kind"), parts[1])...)
	}
}

type access struct{ connected }

func newAccess() resource.Resource { return &access{} }

type accessModel struct {
	ID      types.String `tfsdk:"id"`
	Project types.String `tfsdk:"project"`
	Kind    types.String `tfsdk:"kind"`
	Who     types.String `tfsdk:"principal"`
	Role    types.String `tfsdk:"role"`
	Reason  types.String `tfsdk:"reason"`
}

func (*access) Metadata(_ context.Context, _ resource.MetadataRequest, out *resource.MetadataResponse) {
	out.TypeName = "hirz_project_access"
}

func (*access) Schema(_ context.Context, _ resource.SchemaRequest, out *resource.SchemaResponse) {
	fixed := func(about string, checks ...validator.String) schema.StringAttribute {
		return schema.StringAttribute{Required: true, PlanModifiers: replaces, Validators: checks, MarkdownDescription: about}
	}
	out.Schema = schema.Schema{
		MarkdownDescription: "A role in a project for a person, a machine or a group. Import it as `project/id`.",
		Attributes: map[string]schema.Attribute{
			"id":        idOf("grant"),
			"project":   fixed(aboutProject),
			"kind":      fixed("`user`, `machine` or `group`.", stringvalidator.OneOf("user", "machine", "group")),
			"principal": fixed("The id of who gets it."),
			"role":      fixed("The slug of the role."),
			"reason": schema.StringAttribute{
				Optional: true, Computed: true, Default: stringdefault.StaticString(""), PlanModifiers: replaces,
				MarkdownDescription: "Why, for whoever looks at it later.",
			},
		},
	}
}

func (r *access) Create(ctx context.Context, in resource.CreateRequest, out *resource.CreateResponse) {
	var plan accessModel
	if out.Diagnostics.Append(in.Plan.Get(ctx, &plan)...); out.Diagnostics.HasError() {
		return
	}
	body := map[string]any{
		"principal": map[string]any{"kind": plan.Kind.ValueString(), "id": plan.Who.ValueString()},
		"role":      plan.Role.ValueString(), "reason": plan.Reason.ValueString(),
	}
	var made api.Grant
	if err := r.client.Call(ctx, http.MethodPost, api.Path("projects", plan.Project.ValueString(), "access"), body, &made); err != nil {
		out.Diagnostics.AddError("The access was not given", err.Error())
		return
	}
	plan.ID = types.StringValue(made.ID)
	out.Diagnostics.Append(out.State.Set(ctx, &plan)...)
}

func (r *access) Read(ctx context.Context, in resource.ReadRequest, out *resource.ReadResponse) {
	var state accessModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	var found struct{ Items []api.Grant }
	err := r.client.Call(ctx, http.MethodGet, api.Path("projects", state.Project.ValueString(), "access"), nil, &found)
	if err != nil && !api.Gone(err) {
		out.Diagnostics.AddError("The access cannot be read", err.Error())
		return
	}
	for _, one := range found.Items {
		if one.ID != state.ID.ValueString() {
			continue
		}
		state.Kind, state.Who = types.StringValue(one.Principal.Kind), types.StringValue(one.Principal.ID)
		state.Role, state.Reason = types.StringPointerValue(one.Role), types.StringValue(one.Reason)
		out.Diagnostics.Append(out.State.Set(ctx, &state)...)
		return
	}
	out.State.RemoveResource(ctx)
}

// Everything that could change makes a new grant instead.
func (r *access) Update(context.Context, resource.UpdateRequest, *resource.UpdateResponse) {}

func (r *access) Delete(ctx context.Context, in resource.DeleteRequest, out *resource.DeleteResponse) {
	var state accessModel
	if out.Diagnostics.Append(in.State.Get(ctx, &state)...); out.Diagnostics.HasError() {
		return
	}
	at := api.Path("projects", state.Project.ValueString(), "access", state.ID.ValueString())
	if err := r.client.Call(ctx, http.MethodDelete, at, nil, nil); err != nil && !api.Gone(err) {
		out.Diagnostics.AddError("The access was not taken away", err.Error())
	}
}

func (r *access) ImportState(ctx context.Context, in resource.ImportStateRequest, out *resource.ImportStateResponse) {
	if parts := split(in, out, 2, "shop/0199…"); parts != nil {
		out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root("project"), parts[0])...)
		out.Diagnostics.Append(out.State.SetAttribute(ctx, path.Root("id"), parts[1])...)
	}
}
