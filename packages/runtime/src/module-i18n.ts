import type {
  ModuleNavSlot,
  ModuleUiManifest,
  Tier1Block,
  Tier1Field,
  Tier1UiSchema,
  Tier2HtmlJsPage,
} from "@zeroerp/contracts";
import type { ModuleTranslations, ZeroErpModule } from "@zeroerp/contracts/server";

/**
 * Parses a locale string or HTTP `Accept-Language` header into ordered lowercase
 * BCP-47 lookup candidates (e.g. `"zh-Hant-TW,en;q=0.8"` -> `["zh-hant-tw", "zh-hant", "zh", "en"]`).
 */
export function parseLocaleCandidates(rawLocale?: string): string[] {
  if (!rawLocale?.trim()) return ["en"];

  const tags = rawLocale
    .split(",")
    .map((part) => part.split(";")[0]?.trim().toLowerCase() ?? "")
    .filter((tag) => /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(tag));

  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const parts = tag.split("-");
    for (let i = parts.length; i >= 1; i--) {
      const candidate = parts.slice(0, i).join("-");
      if (!seen.has(candidate)) {
        seen.add(candidate);
        candidates.push(candidate);
      }
    }
  }

  return candidates.length > 0 ? candidates : ["en"];
}

/**
 * Returns the primary base language for a locale string (e.g. `"th-TH"` -> `"th"`).
 */
export function primaryLanguage(rawLocale?: string): string {
  const first = parseLocaleCandidates(rawLocale)[0] ?? "en";
  return first.split("-")[0] ?? "en";
}

/**
 * Looks up a translation key in a module's `translations` map using BCP-47 fallback.
 */
export function lookupModuleTranslation(
  translations: ModuleTranslations | undefined,
  rawLocale: string | undefined,
  key: string,
): string | undefined {
  if (!translations) return undefined;

  const normalizedEntries = new Map<string, Readonly<Record<string, string>>>();
  for (const [loc, catalog] of Object.entries(translations)) {
    normalizedEntries.set(loc.trim().toLowerCase(), catalog);
  }

  for (const candidate of parseLocaleCandidates(rawLocale)) {
    const value = normalizedEntries.get(candidate)?.[key];
    if (value !== undefined) return value;
  }

  return undefined;
}

/**
 * Resolves a module's description for the requested locale, falling back to `mod.description`.
 */
export function resolveModuleDescription(
  mod: Pick<ZeroErpModule, "description" | "translations">,
  rawLocale?: string,
): string | undefined {
  const translated = lookupModuleTranslation(mod.translations, rawLocale, "module.description");
  return translated ?? mod.description;
}

function resolveLocalText(
  translations: ModuleTranslations | undefined,
  rawLocale: string | undefined,
  key: string,
  legacyLocal?: string,
): string | undefined {
  const lang = primaryLanguage(rawLocale);
  if (lang === "en") return undefined;

  const translated = lookupModuleTranslation(translations, rawLocale, key);
  if (translated !== undefined) return translated;

  // Backward compatibility: legacy `*Local` fields represent Thai translations.
  return lang === "th" ? legacyLocal : undefined;
}

function resolveFields(
  translations: ModuleTranslations | undefined,
  rawLocale: string | undefined,
  prefix: string,
  fields: readonly Tier1Field[],
): Tier1Field[] {
  return fields.map((field) => {
    const labelLocal = resolveLocalText(
      translations,
      rawLocale,
      `${prefix}.${field.name}`,
      field.labelLocal,
    );
    const options = field.options?.map((opt) => {
      const optLocal = resolveLocalText(
        translations,
        rawLocale,
        `${prefix}.${field.name}.option.${opt.value}`,
        opt.labelLocal,
      );
      return {
        ...opt,
        ...(optLocal ? { labelLocal: optLocal } : { labelLocal: undefined }),
      };
    });

    const { labelLocal: _prev, options: _prevOpts, ...rest } = field;
    return {
      ...rest,
      ...(labelLocal ? { labelLocal } : {}),
      ...(options ? { options } : {}),
    };
  });
}

function resolveBlock(
  translations: ModuleTranslations | undefined,
  rawLocale: string | undefined,
  screenId: string,
  block: Tier1Block,
): Tier1Block {
  if (block.type === "summary_cards") {
    return {
      ...block,
      cards: block.cards.map((card) => {
        const labelLocal = resolveLocalText(
          translations,
          rawLocale,
          `card.${screenId}.${block.id}.${card.key}`,
          card.labelLocal,
        );
        const { labelLocal: _prev, ...rest } = card;
        return { ...rest, ...(labelLocal ? { labelLocal } : {}) };
      }),
    };
  }

  if (block.type === "form") {
    const titleLocal = resolveLocalText(
      translations,
      rawLocale,
      `block.${screenId}.${block.id}.title`,
      block.titleLocal,
    );
    const descriptionLocal = resolveLocalText(
      translations,
      rawLocale,
      `block.${screenId}.${block.id}.description`,
      block.descriptionLocal,
    );
    const submitLabelLocal = resolveLocalText(
      translations,
      rawLocale,
      `block.${screenId}.${block.id}.submit`,
      block.submitLabelLocal,
    );
    const {
      titleLocal: _prevTitle,
      descriptionLocal: _prevDesc,
      submitLabelLocal: _prevSubmit,
      ...rest
    } = block;
    return {
      ...rest,
      ...(titleLocal ? { titleLocal } : {}),
      ...(descriptionLocal ? { descriptionLocal } : {}),
      ...(submitLabelLocal ? { submitLabelLocal } : {}),
      fields: resolveFields(translations, rawLocale, `field.${screenId}.${block.id}`, block.fields),
    };
  }

  // table block
  const titleLocal = resolveLocalText(
    translations,
    rawLocale,
    `block.${screenId}.${block.id}.title`,
    block.titleLocal,
  );
  const columns = block.columns.map((col) => {
    const labelLocal = resolveLocalText(
      translations,
      rawLocale,
      `col.${screenId}.${block.id}.${col.key}`,
      col.labelLocal,
    );
    const { labelLocal: _prev, ...rest } = col;
    return { ...rest, ...(labelLocal ? { labelLocal } : {}) };
  });
  const createForm = block.createForm
    ? (() => {
        const cfTitleLocal = resolveLocalText(
          translations,
          rawLocale,
          `block.${screenId}.${block.id}.create.title`,
          block.createForm.titleLocal,
        );
        const { titleLocal: _prev, ...rest } = block.createForm;
        return {
          ...rest,
          ...(cfTitleLocal ? { titleLocal: cfTitleLocal } : {}),
          fields: resolveFields(
            translations,
            rawLocale,
            `field.${screenId}.${block.id}.create`,
            block.createForm.fields,
          ),
        };
      })()
    : undefined;
  const rowActions = block.rowActions?.map((action) => {
    const labelLocal = resolveLocalText(
      translations,
      rawLocale,
      `action.${screenId}.${block.id}.${action.id}`,
      action.labelLocal,
    );
    const promptField = action.promptField
      ? (() => {
          const pfLocal = resolveLocalText(
            translations,
            rawLocale,
            `action.${screenId}.${block.id}.${action.id}.prompt.${action.promptField.name}`,
            action.promptField.labelLocal,
          );
          const { labelLocal: _prev, ...rest } = action.promptField;
          return { ...rest, ...(pfLocal ? { labelLocal: pfLocal } : {}) };
        })()
      : undefined;
    const { labelLocal: _prev, promptField: _prevPf, ...rest } = action;
    return {
      ...rest,
      ...(labelLocal ? { labelLocal } : {}),
      ...(promptField ? { promptField } : {}),
    };
  });

  const { titleLocal: _prevTitle, createForm: _prevCf, rowActions: _prevActions, ...rest } = block;
  return {
    ...rest,
    ...(titleLocal ? { titleLocal } : {}),
    columns,
    ...(createForm ? { createForm } : {}),
    ...(rowActions ? { rowActions } : {}),
  };
}

/**
 * Resolves a module's UI manifest (`navItems`, `tier1Schemas`, `tier2Pages`) for the requested locale.
 */
export function resolveModuleUiForLocale(
  translations: ModuleTranslations | undefined,
  ui: ModuleUiManifest,
  rawLocale?: string,
): ModuleUiManifest {
  const navItems: ModuleNavSlot[] = ui.navItems.map((item) => {
    const labelLocal = resolveLocalText(translations, rawLocale, `nav.${item.id}`, item.labelLocal);
    const { labelLocal: _prev, ...rest } = item;
    return { ...rest, ...(labelLocal ? { labelLocal } : {}) };
  });

  const tier1Schemas: Tier1UiSchema[] = ui.tier1Schemas.map((schema) => {
    const titleLocal = resolveLocalText(
      translations,
      rawLocale,
      `screen.${schema.id}.title`,
      schema.titleLocal,
    );
    const descriptionLocal = resolveLocalText(
      translations,
      rawLocale,
      `screen.${schema.id}.description`,
      schema.descriptionLocal,
    );
    const { titleLocal: _prevTitle, descriptionLocal: _prevDesc, ...rest } = schema;
    return {
      ...rest,
      ...(titleLocal ? { titleLocal } : {}),
      ...(descriptionLocal ? { descriptionLocal } : {}),
      blocks: schema.blocks.map((block) => resolveBlock(translations, rawLocale, schema.id, block)),
    };
  });

  const tier2Pages: Tier2HtmlJsPage[] | undefined = ui.tier2Pages?.map((page) => {
    const labelLocal = resolveLocalText(
      translations,
      rawLocale,
      `tier2.${page.id}`,
      page.labelLocal,
    );
    const { labelLocal: _prev, ...rest } = page;
    return { ...rest, ...(labelLocal ? { labelLocal } : {}) };
  });

  return {
    navItems,
    tier1Schemas,
    ...(tier2Pages ? { tier2Pages } : {}),
  };
}
