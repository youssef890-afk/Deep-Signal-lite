export interface OrderedMessage {
  id: string;
  created_at: string;
}

function compareMessages(a: OrderedMessage, b: OrderedMessage): number {
  const timestampOrder = a.created_at.localeCompare(b.created_at);
  return timestampOrder || a.id.localeCompare(b.id);
}

/** Merge message pages and Realtime events without duplicates, in stable order. */
export function mergeMessages<T extends OrderedMessage>(...groups: readonly T[][]): T[] {
  const messages = new Map<string, T>();
  for (const group of groups) {
    for (const message of group) messages.set(message.id, message);
  }
  return [...messages.values()].sort(compareMessages);
}
