// Minimal zero-dependency Jest transformer for native browser ES modules under public/js/.
// Leaves CommonJS files untouched so existing tests (e.g. tree-layout.test.js) work unchanged.

function hasEsmSyntax(src) {
  return /^\s*(?:import\s|export\s)/m.test(src);
}

function transformImports(code) {
  // Side-effect import: import './foo.js';
  code = code.replace(/^\s*import\s+['"]([^'"]+)['"]\s*;?/gm, "require('$1');");

  // Namespace import: import * as ns from './foo.js';
  code = code.replace(
    /^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    "const $1 = require('$2');"
  );

  // Named (possibly multi-line) import: import { a, b as c } from './foo.js';
  code = code.replace(
    /^\s*import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm,
    (_, specifiers, mod) => {
      const mapped = specifiers
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.replace(/\s+as\s+/, ': '))
        .join(', ');
      return `const { ${mapped} } = require('${mod}');`;
    }
  );

  // Default + named import: import def, { a, b as c } from './foo.js';
  code = code.replace(
    /^\s*import\s+([A-Za-z_$][\w$]*)\s*,\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm,
    (_, defName, specifiers, mod) => {
      const mapped = specifiers
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.replace(/\s+as\s+/, ': '))
        .join(', ');
      return `const __m_${defName} = require('${mod}'); const ${defName} = __m_${defName}.default || __m_${defName}; const { ${mapped} } = __m_${defName};`;
    }
  );

  // Default import: import foo from './foo.js';
  code = code.replace(
    /^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    "const __m_$1 = require('$2'); const $1 = __m_$1.default || __m_$1;"
  );

  return code;
}

function transformExports(code) {
  const exported = [];

  // Re-export named: export { a, b as c } from './foo.js';
  code = code.replace(
    /^\s*export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm,
    (_, specifiers, mod) => {
      const lines = specifiers
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const parts = s.split(/\s+as\s+/);
          const srcName = parts[0].trim();
          const outName = (parts[1] || parts[0]).trim();
          return `exports.${outName} = __re.${srcName};`;
        });
      return `(() => { const __re = require('${mod}'); ${lines.join(' ')} })();`;
    }
  );

  // Named export list: export { a, b as c };
  code = code.replace(/^\s*export\s*\{([\s\S]*?)\}\s*;?/gm, (_, specifiers) => {
    const lines = specifiers
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const parts = s.split(/\s+as\s+/);
        const srcName = parts[0].trim();
        const outName = (parts[1] || parts[0]).trim();
        return `exports.${outName} = ${srcName};`;
      });
    return lines.join('\n');
  });

  // export default ...
  code = code.replace(/^\s*export\s+default\s+/gm, 'exports.default = ');

  // export async function name(...) / export function name(...) / export class Name
  code = code.replace(
    /^\s*export\s+(async\s+function|function|class)\s+([A-Za-z_$][\w$]*)/gm,
    (_, decl, name) => {
      exported.push(name);
      return `${decl} ${name}`;
    }
  );

  // export const/let/var name = ...
  code = code.replace(
    /^\s*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
    (_, decl, name) => {
      exported.push(name);
      return `${decl} ${name}`;
    }
  );

  if (exported.length > 0) {
    const unique = Array.from(new Set(exported));
    code += '\n' + unique.map((n) => `exports.${n} = ${n};`).join('\n') + '\n';
  }

  return code;
}

module.exports = {
  process(sourceText) {
    if (!hasEsmSyntax(sourceText)) {
      return { code: sourceText };
    }
    let code = '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\n' + sourceText;
    code = transformImports(code);
    code = transformExports(code);
    return { code };
  },
};
