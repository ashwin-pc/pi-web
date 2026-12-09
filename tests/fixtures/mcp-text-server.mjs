// Minimal MCP server over stdio (newline-delimited JSON-RPC) with two text tools.
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const text = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };
const tools = [
  { name: "word_count", description: "Count the words in a text.", inputSchema: text },
  { name: "reverse", description: "Reverse a text.", inputSchema: text },
];

createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") {
    reply({ protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "text", version: "1.0.0" } });
  } else if (message.method === "tools/list") {
    reply({ tools });
  } else if (message.method === "tools/call") {
    const input = String(message.params?.arguments?.text ?? "");
    const output = message.params?.name === "reverse" ? [...input].reverse().join("") : String(input.trim().split(/\s+/).filter(Boolean).length);
    reply({ content: [{ type: "text", text: output }] });
  } else if (message.id !== undefined) {
    reply({});
  }
});
