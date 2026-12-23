import { searchIndex } from "@/lib/docs/read";

export const dynamic = "force-static";
export const GET = () => Response.json(searchIndex());
