// Check hook call order on conditional render paths, including early exits on errors.
import ts from "typescript";
import { readFileSync } from "node:fs";

const files = ts.sys.readDirectory("src", [".ts", ".tsx"]);
let issues = 0;
for (const file of files) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const line = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  function visit(node, scope) {
    if (ts.isFunctionLike(node)) scope = { exit: null, fn: node };
    if (scope && ts.isReturnStatement(node)) {
      ts.forEachChild(node, child => visit(child, scope));
      scope.exit ??= node;
      return;
    }
    if (scope && ts.isCallExpression(node) && /^(React\.)?use[A-Z]\w*$/.test(node.expression.getText(source))) {
      let guarded = scope.exit;
      for (let n = node; !guarded && n.parent !== scope.fn; n = n.parent) {
        const p = n.parent;
        if (((ts.isIfStatement(p) || ts.isConditionalExpression(p)) && n !== (p.expression ?? p.condition))
          || ts.isIterationStatement(p, false) || ts.isCaseBlock(p) || ts.isTryStatement(p)
          || (ts.isBinaryExpression(p) && n === p.right && ["&&", "||", "??"].includes(p.operatorToken.getText(source)))) guarded = p;
      }
      if (guarded) {
        console.error(`${file}:${line(node)} ${node.expression.getText(source)} can be skipped at line ${line(guarded)}`);
        issues++;
      }
    }
    ts.forEachChild(node, child => visit(child, scope));
  }
  visit(source, null);
}
if (issues) process.exitCode = 1;
else console.log(`Checked hook order in ${files.length} files.`);
