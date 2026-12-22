import { useUiLanguage } from "./use-ui-language";
import type { MessageKey } from "../locales";

// Some legacy labels repeat the English text in Bengali, or refer to list
// ordering rather than link state. Keep the original Studio overrides first.
const networkKeys = {
  "Source IP": "network.phase2.sourceIp",
  "Destination IP": "network.phase2.destinationIp",
  "Event ID": "network.phase2.eventId",
  "Target / Destination IP": "network.phase2.target",
  "Loss": "network.phase2.loss",
  "Latency": "network.phase2.latency",
  "Port / Interface": "network.phase2.port",
  "RouterOS HTTPS Push Script": "network.phase2.push",
  "Interface UP / DOWN": "network.phase2.link",
  "UP / DOWN": "network.phase2.upDown",
  "Management Port": "network.phase2.managementPort",
  "Management IP / Host": "network.phase2.host",
  "Physical Port Grid \u00b7 10GE / GE / SFP+": "network.phase2.physical",
  "Up": "network.phase2.up",
  "Down": "network.phase2.down",
} as const satisfies Record<string, MessageKey>;

export function useNetworkLabel() {
  const { word, t } = useUiLanguage();
  return (label: string) => Object.hasOwn(networkKeys, label)
    ? word(label) ?? t(networkKeys[label as keyof typeof networkKeys])
    : t(label);
}
