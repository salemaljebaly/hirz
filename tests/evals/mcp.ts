/** Calls one tool of an MCP server from a shell: `mcp tickets read_ticket '{"id":7}'`. The known way of a task uses it. */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const [server, name, args = "{}"] = process.argv.slice(2);
const { HIRZ_MCP_CONFIG } = Bun.env;
const servers = Object.assign(
  {},
  ...[HIRZ_MCP_CONFIG!, `${homedir()}/hirz-mcp.json`].map((file) => JSON.parse(readFileSync(file, "utf8")).mcpServers),
);
const { url, headers } = servers[server!];
const client = new Client({ name: "evals", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
const { content } = (await client.callTool({ name: name!, arguments: JSON.parse(args) })) as {
  content: { text: string }[];
};
console.log(content[0]!.text);
await client.close();
