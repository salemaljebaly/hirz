import { test } from "bun:test";
import { deliveryBench } from "../support/deliveries";
import { placeStands } from "../support/services/places";

const { story } = deliveryBench();
for (const kind of ["windows-certificate-store", "windows-server"] as const)
  test(`${kind}: the new certificate is in place and served before the old one is removed`, async () => {
    await story(kind, placeStands[kind]);
  }, 110_000);
