export type ModelRef = { providerID: string; id: string }
export type Override = { from?: ModelRef; to: ModelRef }

export const refOf = (model: ModelRef) => `${model.providerID}/${model.id}`

const same = (a: ModelRef | undefined, b: ModelRef | undefined) =>
  a !== undefined && b !== undefined && refOf(a) === refOf(b)

export function remember(previous: Override | undefined, current: ModelRef | undefined, to: ModelRef): Override {
  const from = previous && same(previous.to, current) ? previous.from : current
  return from ? { from, to } : { to }
}

export function beforePrompt(
  override: Override,
  current: ModelRef | undefined,
  available: (model: ModelRef) => boolean,
): Override | undefined {
  if (!available(override.to) || same(current, override.to)) return undefined
  if (override.from && !same(current, override.from)) return undefined
  return current ? { from: current, to: override.to } : override
}
