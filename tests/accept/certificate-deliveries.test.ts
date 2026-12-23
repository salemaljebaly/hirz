import { test } from "bun:test";
import { type DeliveryKind, deliveryKindNames } from "@hirz/contracts";
import { deliveryBench } from "../support/deliveries";
import { placeStands } from "../support/services/places";

const { story } = deliveryBench();
const stands: Record<DeliveryKind, Parameters<typeof story>[1]> = placeStands;
// Those that run on a computer have a file of their own, because it takes a while to start one.
const computers: DeliveryKind[] = ["linux-server", "windows-certificate-store", "windows-server"];
for (const kind of deliveryKindNames.filter((one) => !computers.includes(one)))
  test(`${kind}: the new certificate is in place and served before the old one is removed`, async () => {
    await story(kind, stands[kind]);
  }, 60_000);
