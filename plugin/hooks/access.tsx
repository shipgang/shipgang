import type { EngineInterface, RenderInput } from "claude-code";
import type { LaunchAccess, Manager } from "../types";
import { permissionLabel, permissions } from "../shared/access";
import { ink } from "./appearance";

type Vendor = Manager["catalog"][number];
export function launchKey(server: string, entry: Vendor) {
  return JSON.stringify([server, entry.agent, entry.sandbox, entry.sandboxes, entry.policy, entry.permission]);
}

export const editable = (entry: Vendor) => !!entry.permission && !entry.locked;

export function elevatedAccess(entry: Pick<Vendor, "agent" | "policy">, sandbox?: string, permission?: string) {
  if (sandbox === "off" || permission === "always-approve" || permission === "agent-full-access" || permission === "allowAll") return true;
  if (permission) return entry.agent === "agy" && permission === "auto";
  return entry.agent === "pi" || /without approval|nothing is asked|no approval/i.test(entry.policy);
}

export function sandboxLabel(sandbox?: string) {
  return sandbox === "off" ? "No sandbox · can write outside the project"
    : sandbox === "read-only" ? "Temp files writable · reads allowed, network on macOS"
    : sandbox === "strict" ? "Limited reads · project writes allowed" : "Project writes and network allowed";
}

export function accessPicker($: EngineInterface, e: RenderInput<"Pane">,
  entry: LaunchAccess & { agent: string; sandboxes?: string[]; policy: string },
  selected: LaunchAccess, change: (selection: LaunchAccess) => Promise<void>) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { agent } = entry;
  const sandbox = selected.sandbox || entry.sandbox;
  const permission = selected.permission || entry.permission;
  const modes = editable(entry as Vendor) ? permissions(agent) : [];
  const choices = (field: "sandbox" | "permission", items: string[], active?: string) =>
    <Box gap={1} flexWrap="wrap">
      {items.map(value => value === active ? <Text key={field + value} bold color={ink.focus}>● {value}</Text>
        : <Button key={field + ":" + agent + ":" + value} onPress={() => change({ [field]: value })}>{value}</Button>)}
    </Box>;
  return <Box flexDirection="column">
    {entry.sandboxes?.length ? <Box flexDirection="column">
      <Text color={ink.quiet} bold>SANDBOX</Text>
      {choices("sandbox", entry.sandboxes, sandbox)}
      {agent === "grok" && entry.permission && <Text color={sandbox === "off" ? "error" : "inactive"}>
        {sandboxLabel(sandbox)}
      </Text>}
    </Box> : null}
    {!!modes.length && <Box flexDirection="column">
      <Text color={ink.quiet} bold>PERMISSION</Text>
      {choices("permission", modes, permission)}
    </Box>}
    <Text color="warning">{permission !== entry.permission && permissionLabel(agent, permission!) || entry.policy}</Text>
  </Box>;
}
