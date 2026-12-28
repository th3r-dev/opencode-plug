import {
  applyEdits,
  createScanner,
  findNodeAtLocation,
  modify,
  parse,
  parseTree,
  type JSONPath,
  type ParseError,
} from "jsonc-parser"

type Json = Record<string, unknown>

export type Section = "providers" | "provider"
export type ModelInput = { alias: string; modelID: string; name: string }
export type Definition = ModelInput & { section: Section; providerID: string }

const REAL_ID: Record<Section, string> = { providers: "modelID", provider: "id" }
const SECTIONS = Object.keys(REAL_ID) as Section[]
const VALID_ALIAS = /^[^\s#]+$/

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const child = (value: unknown, key: string) =>
  isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined

const text = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback)

const COMMA = 5
const END_OF_FILE = 17

function commaAfter(source: string, from: number, until: number) {
  const scanner = createScanner(source)
  scanner.setPosition(from)
  for (let token = scanner.scan(); token !== END_OF_FILE && scanner.getTokenOffset() < until; token = scanner.scan())
    if (token === COMMA) return scanner.getTokenOffset()
  return undefined
}

function remove(source: string, path: JSONPath) {
  const tree = parseTree(source, [], { allowTrailingComma: true })
  const property = tree && findNodeAtLocation(tree, path)?.parent
  const owner = property?.parent
  if (!property || !owner?.children) return source
  const index = owner.children.indexOf(property)
  const ownerEnd = owner.offset + owner.length
  const end = property.offset + property.length
  const comma = commaAfter(source, end, ownerEnd)
  const before = source.slice(0, property.offset)
  const after = comma === undefined ? source.slice(end) : source.slice(end, comma) + source.slice(comma + 1)
  if (index < owner.children.length - 1) return before + after.trimStart()
  const previous = owner.children[index - 1]
  const previousComma = previous && commaAfter(source, previous.offset + previous.length, property.offset)
  const kept =
    previousComma === undefined ? before : before.slice(0, previousComma) + before.slice(previousComma + 1)
  return kept.trimEnd() + after
}

const set = (source: string, path: JSONPath, value: unknown) =>
  value === undefined
    ? remove(source, path)
    : applyEdits(source, modify(source, path, value, { formattingOptions: { tabSize: 2, insertSpaces: true } }))

export function parseConfig(source: string): Json {
  const errors: ParseError[] = []
  const value: unknown = parse(source, errors, { allowTrailingComma: true })
  if (errors.length > 0 || !isObject(value)) throw new Error("The config file is not valid JSON, so it was not changed")
  return value
}

export function definitions(source: string): Definition[] {
  const config = parseConfig(source)
  return SECTIONS.flatMap((section) =>
    Object.entries(child(config, section) ?? {}).flatMap(([providerID, provider]) =>
      Object.entries(child(provider, "models") ?? {}).map(([alias, model]) => ({
        section,
        providerID,
        alias,
        modelID: text(child(model, REAL_ID[section]), alias),
        name: text(child(model, "name"), alias),
      })),
    ),
  )
}

function sectionOf(config: Json, providerID: string): Section {
  return SECTIONS.find((section) => child(child(config, section), providerID) !== undefined) ?? "providers"
}

function assertFree(source: string, providerID: string, alias: string) {
  if (!VALID_ALIAS.test(alias)) throw new Error(`"${alias}" can't be a model name: no spaces or #`)
  if (definitions(source).some((item) => item.providerID === providerID && item.alias === alias))
    throw new Error(`${providerID}/${alias} already exists`)
}

const fields = (section: Section, input: ModelInput) => ({
  [REAL_ID[section]]: input.modelID === input.alias ? undefined : input.modelID,
  name: input.name,
})

export function addModel(source: string, providerID: string, input: ModelInput) {
  assertFree(source, providerID, input.alias)
  const section = sectionOf(parseConfig(source), providerID)
  return set(source, [section, providerID, "models", input.alias], fields(section, input))
}

export function editModel(source: string, target: Definition, input: ModelInput) {
  const path = [target.section, target.providerID, "models"]
  if (input.alias === target.alias)
    return Object.entries(fields(target.section, input)).reduce(
      (result, [key, value]) => set(result, [...path, target.alias, key], value),
      source,
    )
  assertFree(source, target.providerID, input.alias)
  const current = child(child(child(child(parseConfig(source), target.section), target.providerID), "models"), target.alias)
  const added = set(source, [...path, input.alias], {
    ...(isObject(current) ? current : {}),
    ...fields(target.section, input),
  })
  return references(added, target).reduce(
    (result, reference) => set(result, reference.path, reference.renamed(input.alias)),
    set(added, [...path, target.alias], undefined),
  )
}

export function deleteModel(source: string, target: Definition) {
  return references(source, target).reduce(
    (result, reference) => set(result, reference.path, undefined),
    set(source, [target.section, target.providerID, "models", target.alias], undefined),
  )
}

type Reference = { path: string[]; renamed: (alias: string) => unknown }

function references(source: string, target: Definition): Reference[] {
  const ref = `${target.providerID}/${target.alias}`
  const visit = (value: unknown, path: string[]): Reference[] => {
    if (typeof value === "string") {
      if (value !== ref && !value.startsWith(`${ref}#`)) return []
      return [{ path, renamed: (alias) => `${target.providerID}/${alias}${value.slice(ref.length)}` }]
    }
    if (!isObject(value)) return []
    if (value.providerID === target.providerID && value.model === target.alias)
      return [{ path, renamed: (alias) => ({ ...value, model: alias }) }]
    return Object.entries(value).flatMap(([key, item]) => visit(item, [...path, key]))
  }
  return Object.entries(parseConfig(source))
    .filter(([key]) => !SECTIONS.includes(key as Section))
    .flatMap(([key, value]) => visit(value, [key]))
}
