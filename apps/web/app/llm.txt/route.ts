export const dynamic = "force-static";
/** Some look for it under this name. */
export const GET = () => new Response(null, { status: 308, headers: { location: "/llms.txt" } });
