import type { Services } from "./context";

export type Way = { orgId: string; gatewayId: string | null };
/** How a service is reached: straight from here, or through a gateway inside its network. */
export const wayOf = async (services: Services, _way: Way) => ({ send: services.send, reach: services.reach });
