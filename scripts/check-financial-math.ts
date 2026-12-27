import { existsSync } from "node:fs";
import { Glob } from "bun";
import ts from "typescript";

const TARGET_GLOBS = [
  "packages/ledger/src/**/*.ts",
  "packages/core/src/settlements.service.ts",
  "packages/core/src/statement-parser.ts",
  "packages/runtime/src/bank-reconciliation.service.ts",
  "packages/pack-th/src/tax-calculator.ts",
  "packages/pack-th/src/bot-fx.ts",
  "packages/pack-global/src/tax-calculator.ts",
  "packages/pack-global/src/posting-rules.ts",
  "packages/contracts/src/posting-plan.ts",
  "packages/connectors/src/stripe.connector.ts",
  "packages/connectors/src/wise.connector.ts",
  "packages/core/src/statement-parser-xml.ts",
  "packages/core/src/procurement.service.ts",
  "packages/core/src/procurement-sourcing.service.ts",
  "packages/core/src/quotations.service.ts",
  "packages/runtime/src/procurement.orchestrator.ts",
];

const files: string[] = [];
for (const pattern of TARGET_GLOBS) {
  if (!pattern.includes("*")) {
    if (existsSync(pattern)) files.push(pattern);
    continue;
  }
  const base = pattern.split("/**")[0]!;
  if (!existsSync(base)) continue;
  const glob = new Glob(pattern);
  for await (const f of glob.scan(".")) {
    files.push(f);
  }
}

if (files.length === 0) {
  console.log("check-financial-math: no financial module files present yet (skipping)");
  process.exit(0);
}

const ARITHMETIC_OPS = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
]);

const program = ts.createProgram(files, {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  noEmit: true,
});
const checker = program.getTypeChecker();
const violations: string[] = [];

const isNumberType = (t: ts.Type): boolean =>
  Boolean(t.flags & (ts.TypeFlags.Number | ts.TypeFlags.NumberLiteral));

for (const file of files) {
  const sf = program.getSourceFile(file);
  if (!sf) continue;
  const visit = (node: ts.Node) => {
    // Allow loop counter increments/length offsets annotated with // financial-math-ok
    const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const lineText = sf.text.split("\n")[pos.line] ?? "";
    if (!lineText.includes("financial-math-ok")) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const fn = node.expression.text;
        if (fn === "parseFloat" || fn === "Number") {
          violations.push(`${file}:${pos.line + 1}: forbidden ${fn}() in financial module`);
        }
      }
      if (ts.isBinaryExpression(node) && ARITHMETIC_OPS.has(node.operatorToken.kind)) {
        const lt = checker.getTypeAtLocation(node.left);
        const rt = checker.getTypeAtLocation(node.right);
        if (isNumberType(lt) && isNumberType(rt)) {
          violations.push(
            `${file}:${pos.line + 1}: JS number arithmetic (${node.operatorToken.getText(sf)}) in financial module; use decimal.js`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

if (violations.length > 0) {
  console.error("Financial math guardrail violations:");
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(`check-financial-math: OK (${files.length} files checked)`);
