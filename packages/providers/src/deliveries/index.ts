import type { DeliveryKind } from "@hirz/contracts";
import { acmDelivery, awsSecretDelivery, elbDelivery } from "./aws";
import { keyVaultDelivery } from "./azure";
import { chefDelivery } from "./chef";
import { cloudflareDelivery } from "./cloudflare";
import type { Delivering } from "./delivery";
import { f5Delivery } from "./f5";
import { googleDelivery } from "./google-cloud";
import { impervaDelivery } from "./imperva";
import { kempDelivery } from "./kemp";
import { linuxDelivery } from "./linux";
import { netscalerDelivery } from "./netscaler";
import { nutanixDelivery } from "./nutanix";
import { paloAltoDelivery, paloAltoProfileDelivery } from "./palo-alto";
import { windowsFilesDelivery, windowsStoreDelivery } from "./windows";

export const deliverings: { [K in DeliveryKind]: Delivering<any, K> } = {
  "aws-certificate-manager": acmDelivery,
  "aws-elastic-load-balancer": elbDelivery,
  "aws-secrets-manager": awsSecretDelivery,
  "azure-key-vault": keyVaultDelivery,
  chef: chefDelivery,
  "cloudflare-custom-certificate": cloudflareDelivery,
  "f5-big-ip": f5Delivery,
  "gcp-certificate-manager": googleDelivery,
  imperva: impervaDelivery,
  "kemp-loadmaster": kempDelivery,
  "linux-server": linuxDelivery,
  netscaler: netscalerDelivery,
  "nutanix-prism-central": nutanixDelivery,
  "palo-alto-networks": paloAltoDelivery,
  "palo-alto-networks-ssl-tls-profile": paloAltoProfileDelivery,
  "windows-certificate-store": windowsStoreDelivery,
  "windows-server": windowsFilesDelivery,
};
