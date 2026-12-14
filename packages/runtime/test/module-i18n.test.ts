import { describe, expect, it } from "bun:test";
import type { ModuleUiManifest } from "@zeroerp/contracts";
import type { ZeroErpModule } from "@zeroerp/contracts/server";
import {
  lookupModuleTranslation,
  parseLocaleCandidates,
  resolveModuleDescription,
  resolveModuleUiForLocale,
} from "../src/module-i18n.ts";

describe("module-i18n multi-language resolution", () => {
  it("parses BCP-47 tags and Accept-Language headers with region fallback", () => {
    expect(parseLocaleCandidates(undefined)).toEqual(["en"]);
    expect(parseLocaleCandidates("th-TH")).toEqual(["th-th", "th"]);
    expect(parseLocaleCandidates("zh-Hant-TW, ja-JP;q=0.8, en;q=0.5")).toEqual([
      "zh-hant-tw",
      "zh-hant",
      "zh",
      "ja-jp",
      "ja",
      "en",
    ]);
  });

  it("resolves module descriptions across multiple locales with English fallback", () => {
    const mod: Pick<ZeroErpModule, "description" | "translations"> = {
      description: "Monthly departmental budgets.",
      translations: {
        th: { "module.description": "งบประมาณรายเดือนตามแผนก" },
        ja: { "module.description": "部門別の月次予算管理" },
        "zh-hant": { "module.description": "部門月度預算管理" },
      },
    };

    expect(resolveModuleDescription(mod, "en")).toBe("Monthly departmental budgets.");
    expect(resolveModuleDescription(mod, "th")).toBe("งบประมาณรายเดือนตามแผนก");
    expect(resolveModuleDescription(mod, "th-TH,en;q=0.8")).toBe("งบประมาณรายเดือนตามแผนก");
    expect(resolveModuleDescription(mod, "ja")).toBe("部門別の月次予算管理");
    expect(resolveModuleDescription(mod, "zh-Hant-TW")).toBe("部門月度預算管理");
    expect(resolveModuleDescription(mod, "vi")).toBe("Monthly departmental budgets.");
  });

  it("resolves Tier-1 UI, navItems, and tier2Pages for any language while keeping legacy th fallback", () => {
    const ui: ModuleUiManifest = {
      navItems: [
        {
          id: "budgets",
          labelEn: "Budgets",
          labelLocal: "งบประมาณ",
          href: "/modules/ext.budgets/budgets",
          surface: "erp",
        },
      ],
      tier1Schemas: [
        {
          schemaVersion: 1,
          id: "budgets",
          titleEn: "Budgets",
          titleLocal: "งบประมาณ",
          descriptionEn: "Track monthly budgets",
          descriptionLocal: "ติดตามงบประมาณรายเดือน",
          blocks: [
            {
              type: "summary_cards",
              id: "summary",
              sourcePath: "/summary",
              cards: [{ key: "total", labelEn: "Total", labelLocal: "รวม" }],
            },
            {
              type: "table",
              id: "lines",
              titleEn: "Budget Lines",
              titleLocal: "รายการงบประมาณ",
              sourcePath: "/lines",
              columns: [{ key: "name", labelEn: "Name", labelLocal: "ชื่อ" }],
            },
          ],
        },
      ],
      tier2Pages: [
        {
          id: "overview",
          subpath: "overview",
          labelEn: "Overview",
          labelLocal: "ภาพรวม",
          esmUrl: "/api/v1/m/ext.budgets/assets/overview.js",
          integritySha256: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        },
      ],
    };

    const translations = {
      ja: {
        "nav.budgets": "予算",
        "screen.budgets.title": "予算管理",
        "screen.budgets.description": "月次予算を追跡します",
        "card.budgets.summary.total": "合計",
        "block.budgets.lines.title": "予算明細",
        "col.budgets.lines.name": "名称",
        "tier2.overview": "概要",
      },
    };

    // Japanese resolves from `translations.ja`
    const jaUi = resolveModuleUiForLocale(translations, ui, "ja");
    expect(jaUi.navItems[0]?.labelLocal).toBe("予算");
    expect(jaUi.tier1Schemas[0]?.titleLocal).toBe("予算管理");
    expect(jaUi.tier1Schemas[0]?.descriptionLocal).toBe("月次予算を追跡します");
    expect(jaUi.tier2Pages?.[0]?.labelLocal).toBe("概要");

    // Thai falls back to legacy `*Local` fields when not in `translations.th`
    const thUi = resolveModuleUiForLocale(translations, ui, "th");
    expect(thUi.navItems[0]?.labelLocal).toBe("งบประมาณ");
    expect(thUi.tier1Schemas[0]?.titleLocal).toBe("งบประมาณ");

    // Unsupported language (e.g. Vietnamese) strips Thai legacy `*Local` so UI cleanly falls back to English
    const viUi = resolveModuleUiForLocale(translations, ui, "vi");
    expect(viUi.navItems[0]?.labelLocal).toBeUndefined();
    expect(viUi.tier1Schemas[0]?.titleLocal).toBeUndefined();

    // English returns undefined for `*Local`
    const enUi = resolveModuleUiForLocale(translations, ui, "en");
    expect(enUi.navItems[0]?.labelLocal).toBeUndefined();
    expect(lookupModuleTranslation(translations, "ja-JP", "nav.budgets")).toBe("予算");
  });
});
