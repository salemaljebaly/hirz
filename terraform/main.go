// The provider of Hirz for Terraform and OpenTofu, and through a bridge for Pulumi.
package main

import (
	"context"
	"flag"
	"log"

	"github.com/hashicorp/terraform-plugin-framework/providerserver"

	"github.com/salemaljebaly/hirz/terraform/internal/provider"
)

// version is set when a release is built.
var version = "0.0.0"

func main() {
	debug := flag.Bool("debug", false, "wait for a debugger")
	flag.Parse()
	err := providerserver.Serve(context.Background(), provider.New(version), providerserver.ServeOpts{
		Address: "registry.terraform.io/salemaljebaly/hirz",
		Debug:   *debug,
	})
	if err != nil {
		log.Fatal(err)
	}
}
