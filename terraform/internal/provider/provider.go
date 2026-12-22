// Package provider is what Terraform, OpenTofu and Pulumi see of Hirz.
package provider

import (
	"context"
	"fmt"
	"os"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/ephemeral"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/provider"
	"github.com/hashicorp/terraform-plugin-framework/provider/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/salemaljebaly/hirz/terraform/internal/api"
)

type hirz struct{ version string }

// New makes the provider.
func New(version string) func() provider.Provider {
	return func() provider.Provider { return &hirz{version} }
}

type settings struct {
	URL       types.String `tfsdk:"url"`
	Token     types.String `tfsdk:"token"`
	SignIn    types.String `tfsdk:"sign_in"`
	Machine   types.String `tfsdk:"machine"`
	Secret    types.String `tfsdk:"client_secret"`
	IDToken   types.String `tfsdk:"id_token"`
	TokenFile types.String `tfsdk:"token_file"`
	AllowHTTP types.Bool   `tfsdk:"allow_http"`
}

func (p *hirz) Metadata(_ context.Context, _ provider.MetadataRequest, out *provider.MetadataResponse) {
	out.TypeName = "hirz"
	out.Version = p.version
}

func (p *hirz) Schema(_ context.Context, _ provider.SchemaRequest, out *provider.SchemaResponse) {
	text := func(about string) schema.StringAttribute {
		return schema.StringAttribute{Optional: true, MarkdownDescription: about}
	}
	hidden := func(about string) schema.StringAttribute {
		return schema.StringAttribute{Optional: true, Sensitive: true, MarkdownDescription: about}
	}
	out.Schema = schema.Schema{
		MarkdownDescription: "Reads and manages secrets, projects and access of a Hirz server.",
		Attributes: map[string]schema.Attribute{
			"url":           text("The address of the server. Or `HIRZ_URL`."),
			"token":         hidden("A token of Hirz. Or `HIRZ_TOKEN`. Signing in as a machine is better."),
			"sign_in":       text("How the machine proves who it is: `universal`, `oidc`, `jwt`, `kubernetes` or `spiffe`. Or `HIRZ_SIGN_IN`."),
			"machine":       text("The id of the machine identity, or the client id for `universal`. Or `HIRZ_MACHINE`."),
			"client_secret": hidden("For `universal`. Or `HIRZ_CLIENT_SECRET`."),
			"id_token": hidden("The token of the platform. Or `HIRZ_ID_TOKEN`. HCP Terraform and GitHub Actions need nothing here: " +
				"`TFC_WORKLOAD_IDENTITY_TOKEN_HIRZ`, `TFC_WORKLOAD_IDENTITY_TOKEN` and the token of a job are found by themselves."),
			"token_file": text("Where the token of the platform is. Or `HIRZ_TOKEN_FILE`."),
			"allow_http": schema.BoolAttribute{
				Optional:            true,
				MarkdownDescription: "Allow a server without encryption, on a network you trust. Or `HIRZ_ALLOW_HTTP=1`.",
			},
		},
	}
}

// either takes what the configuration says, else what the environment says.
func either(value types.String, names ...string) string {
	if !value.IsNull() {
		return value.ValueString()
	}
	for _, name := range names {
		if found := os.Getenv(name); found != "" {
			return found
		}
	}
	return ""
}

func (p *hirz) Configure(ctx context.Context, in provider.ConfigureRequest, out *provider.ConfigureResponse) {
	var set settings
	out.Diagnostics.Append(in.Config.Get(ctx, &set)...)
	for name, value := range map[string]types.String{
		"url": set.URL, "token": set.Token, "sign_in": set.SignIn, "machine": set.Machine,
		"client_secret": set.Secret, "id_token": set.IDToken, "token_file": set.TokenFile,
	} {
		if value.IsUnknown() {
			out.Diagnostics.AddAttributeError(path.Root(name), "This has to be known before anything is made", "Give it as a value or a variable.")
		}
	}
	if out.Diagnostics.HasError() {
		return
	}
	address := either(set.URL, "HIRZ_URL")
	if address == "" {
		out.Diagnostics.AddAttributeError(path.Root("url"), "There is no address of a server", "Set url or HIRZ_URL.")
		return
	}
	token := either(set.Token, "HIRZ_TOKEN")
	var signIn api.SignIn
	if token == "" || !set.SignIn.IsNull() {
		var err error
		if signIn, err = signInOf(set, address); err != nil {
			out.Diagnostics.AddError("Nothing says who signs in", err.Error())
			return
		}
		token = ""
	}
	http := set.AllowHTTP.ValueBool() || os.Getenv("HIRZ_ALLOW_HTTP") == "1"
	client, err := api.New(address, "hirz-terraform/"+p.version, token, signIn, http)
	if err != nil {
		out.Diagnostics.AddAttributeError(path.Root("url"), "This address cannot be used", err.Error())
		return
	}
	out.ResourceData, out.DataSourceData, out.EphemeralResourceData = client, client, client
}

func (p *hirz) Resources(context.Context) []func() resource.Resource {
	return []func() resource.Resource{newProject, newEnvironment, newSecret, newMachine, newMachineSignIn, newAccess}
}

func (p *hirz) DataSources(context.Context) []func() datasource.DataSource {
	return []func() datasource.DataSource{newProjectData, newSecretsData}
}

func (p *hirz) EphemeralResources(context.Context) []func() ephemeral.EphemeralResource {
	return []func() ephemeral.EphemeralResource{newSecretsEphemeral, newSecretEphemeral}
}

// connected is the part that everything here shares.
type connected struct{ client *api.Client }

func (c *connected) take(data any, out *diag.Diagnostics) {
	if data == nil {
		return
	}
	client, ok := data.(*api.Client)
	if !ok {
		out.AddError("The provider is not set up", fmt.Sprintf("It handed over a %T.", data))
		return
	}
	c.client = client
}

func (c *connected) Configure(_ context.Context, in resource.ConfigureRequest, out *resource.ConfigureResponse) {
	c.take(in.ProviderData, &out.Diagnostics)
}
