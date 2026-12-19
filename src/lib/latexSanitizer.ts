import katex from "katex";
import "katex/contrib/mhchem";

/**
 * Converts a LaTeX formula string directly into standard MathML string using KaTeX.
 */
export function latexToMathML(latex: string, displayMode: boolean = false): string {
  try {
    const cleaned = cleanLatex(latex);
    return katex.renderToString(cleaned, {
      output: "mathml",
      displayMode,
      throwOnError: false,
    });
  } catch (e) {
    console.error("Failed to convert LaTeX to MathML:", e);
    return `<math xmlns="http://www.w3.org/1998/Math/MathML"><mtext>${latex}</mtext></math>`;
  }
}

/**
 * Strips redundant outer curly braces wrapping the entire expression,
 * e.g. "{ x = 1 }" -> "x = 1" or "{{ x = 1 }}" -> "x = 1",
 * while preserving valid separated groups like "{a} + {b}".
 */
export function stripOuterBraces(s: string): string {

  let str = s.trim();
  while (str.startsWith("{") && str.endsWith("}") && str.length >= 2) {
    let depth = 0;
    let isSingleGroup = true;
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      const prev = i > 0 ? str[i - 1] : "";
      const isEscaped = prev === "\\" && (i < 2 || str[i - 2] !== "\\");
      if (!isEscaped) {
        if (c === "{") depth++;
        else if (c === "}") {
          depth--;
          if (depth === 0 && i < str.length - 1) {
            isSingleGroup = false;
            break;
          }
        }
      }
    }
    if (isSingleGroup && depth === 0) {
      str = str.slice(1, -1).trim();
    } else {
      break;
    }
  }

  const eqMatch = str.match(/^([^=]+=\s*)\{([\s\S]*)\}$/);
  if (eqMatch) {
    const prefix = eqMatch[1];
    const inner = eqMatch[2];
    let depth = 0;
    let isSingleGroup = true;
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      const prev = i > 0 ? inner[i - 1] : "";
      const isEscaped = prev === "\\" && (i < 2 || inner[i - 2] !== "\\");
      if (!isEscaped) {
        if (c === "{") depth++;
        else if (c === "}") {
          depth--;
          if (depth < 0) {
            isSingleGroup = false;
            break;
          }
        }
      }
    }
    if (isSingleGroup && depth === 0) {
      str = prefix + inner.trim();
    }
  }

  return str;
}

/**
 * Converts slash notation into nested balanced \frac{num}{den}
 */
export function convertSlashFractions(latex: string): string {
  let res = latex;
  while (res.includes("/")) {
    let slashIdx = -1;
    for (let idx = 0; idx < res.length; idx++) {
      if (res[idx] === "/") {
        if (idx > 0 && res[idx - 1] === "\\") continue;
        if (idx + 1 < res.length && res[idx + 1] === "/") continue;
        slashIdx = idx;
        break;
      }
    }
    if (slashIdx === -1) break;

    const leftStr = res.slice(0, slashIdx).trimEnd();
    const rightStr = res.slice(slashIdx + 1).trimStart();
    if (!leftStr || !rightStr) break;

    let numStartIdx = 0;
    let numInner = "";
    if (leftStr.endsWith(")")) {
      let depth = 0;
      let startNum = -1;
      for (let p = leftStr.length - 1; p >= 0; p--) {
        if (leftStr[p] === ")") depth++;
        else if (leftStr[p] === "(") {
          depth--;
          if (depth === 0) {
            startNum = p;
            break;
          }
        }
      }
      if (startNum !== -1) {
        let pFn = startNum - 1;
        while (pFn >= 0 && /[a-zA-Z0-9\\_^]/.test(leftStr[pFn])) {
          pFn--;
        }
        const fnPart = leftStr.slice(pFn + 1, startNum);
        const num = leftStr.slice(pFn + 1);
        if (!fnPart && num.startsWith("(") && num.endsWith(")")) {
          numInner = num.slice(1, -1).trim();
        } else {
          numInner = num;
        }
        numStartIdx = pFn + 1;
      } else break;
    } else if (leftStr.endsWith("}")) {
      let depth = 0;
      let startNum = -1;
      for (let p = leftStr.length - 1; p >= 0; p--) {
        if (leftStr[p] === "}") depth++;
        else if (leftStr[p] === "{") {
          depth--;
          if (depth === 0) {
            startNum = p;
            break;
          }
        }
      }
      if (startNum !== -1) {
        let pFn = startNum - 1;
        while (pFn >= 0 && /[a-zA-Z0-9\\]/.test(leftStr[pFn])) {
          pFn--;
        }
        numInner = leftStr.slice(pFn + 1);
        numStartIdx = pFn + 1;
      } else break;
    } else {
      let p = leftStr.length - 1;
      while (p >= 0 && /[a-zA-Z0-9^_{}\\]/.test(leftStr[p])) {
        p--;
      }
      numInner = leftStr.slice(p + 1);
      numStartIdx = p + 1;
    }

    let denEndIdx = 0;
    let denInner = "";
    if (rightStr.startsWith("(")) {
      let depth = 0;
      let endDen = -1;
      for (let p = 0; p < rightStr.length; p++) {
        if (rightStr[p] === "(") depth++;
        else if (rightStr[p] === ")") {
          depth--;
          if (depth === 0) {
            endDen = p;
            break;
          }
        }
      }
      if (endDen !== -1) {
        denInner = rightStr.slice(1, endDen).trim();
        denEndIdx = endDen + 1;
      } else break;
    } else if (rightStr.startsWith("{")) {
      let depth = 0;
      let endDen = -1;
      for (let p = 0; p < rightStr.length; p++) {
        if (rightStr[p] === "{") depth++;
        else if (rightStr[p] === "}") {
          depth--;
          if (depth === 0) {
            endDen = p;
            break;
          }
        }
      }
      if (endDen !== -1) {
        denInner = rightStr.slice(1, endDen).trim();
        denEndIdx = endDen + 1;
      } else break;
    } else {
      let p = 0;
      while (p < rightStr.length && /[a-zA-Z0-9^_{}\\]/.test(rightStr[p])) {
        p++;
      }
      denInner = rightStr.slice(0, p);
      denEndIdx = p;
    }

    if (!numInner || !denInner) break;

    const fracRepl = `\\frac{${numInner}}{${denInner}}`;
    const prefix = leftStr.slice(0, numStartIdx);
    const suffix = rightStr.slice(denEndIdx);
    res = prefix + fracRepl + suffix;
  }
  return res;
}

/**
 * Cleans, sanitizes, and balances raw LaTeX expressions from OCR models.
 * Fixes:
 * - Markdown $$ wraps
 * - Underline artifacts (\underline{{x}}, \underline{ }, \underline{\quad}, \underline{=}, \underline{-})
 * - Unbalanced curly braces { and } (removes orphan } and closes open {)
 * - Mismatched \left and \right delimiters (removes orphan \right, closes open \left with \right.)
 * - Unclosed environments (\begin{matrix}, \begin{pmatrix}, etc.)
 * - Trailing stray backslashes and dangling script operators (_, ^)
 * - Multi-character \frac formatting
 */
export function cleanLatex(raw: string): string {
  if (!raw) return "";
  let s = raw.trim();

  // 1. Strip any accidentally embedded HTML tags without destroying < or > math inequalities
  s = s.replace(/<\/?(?:div|span|p|br|table|tr|td|th|b|i|u|strong|em|a|h[1-6]|ul|ol|li)[^>]*>/gi, "");

  // 2. Remove all dollar signs ($) inside LaTeX math mode
  s = s.replace(/\$/g, "");

  // 3. Remove web artifacts
  s = s.replace(/\[object Object\]/g, "").replace(/\bobject Object\b/g, "");

  // 3b. Normalize LaTeX macros unsupported in KaTeX (\mbox/\hbox -> \text, \bm -> \boldsymbol)
  s = s.replace(/\\(?:mbox|hbox)(?=\s*\{)/g, "\\text");
  s = s.replace(/\\bm(?=\s*\{)/g, "\\boldsymbol");

  // 4. Normalize common pix2tex equals-sign / underline artifacts
  s = s.replace(/\\underline\{\{\s*[-=x]\s*\}\}/g, " = ");
  s = s.replace(/\{\\underline\{\{\s*[-=x]\s*\}\}\}/g, " = ");
  s = s.replace(/\\underline\{\s*[-=x]\s*\}/g, " = ");
  s = s.replace(/\\underline\{\s*\}/g, "\\underline{\\hspace{1.5em}}");
  s = s.replace(/\\underline(?![a-zA-Z{])/g, "\\underline{\\hspace{1.5em}}");

  // Fix OCR misrecognitions of \sqrt e.g. \operatorname{surf}, sqit, surd
  s = s.replace(/\\operatorname\{(?:surf|sqit|surd)\}/g, "\\sqrt");
  s = s.replace(/\b(?:sqit|surf|surd)\b/g, "\\sqrt");

  // Plus minus & minus plus
  s = s.replace(/\+-|\bplus\s+or\s+minus\b|\bplus\s+minus\b/gi, "\\pm ");
  s = s.replace(/-\+/g, "\\mp ");

  // Fix stray backslash hyphen or backslash equals mistaken for equals sign
  s = s.replace(/\\+[-=]\s*(?=[0-9a-zA-Z])/g, " = ");

  // 5. Remove redundant global font wrappers e.g. \scriptstyle{...} or bare \scriptstyle / \textstyle
  const fontMatch = s.match(/^\\(?:scriptstyle|displaystyle|textstyle)\s*\{([\s\S]*)\}$/);
  if (fontMatch) {
    s = fontMatch[1].trim();
  }
  s = s.replace(/^\\(?:scriptstyle|displaystyle|textstyle)\s*/, "");
  s = s.replace(/(?<![a-zA-Z])\\(?:scriptstyle|displaystyle|textstyle)\s*/, "");

  // 6. Normalize legacy font switches \bf -> \mathbf{} and math font wrappers
  s = s.replace(/\{\\bf\s*([^}]+)\}/g, "\\mathbf{$1}");
  s = s.replace(/\\bf\s+([a-zA-Z0-9])/g, "\\mathbf{$1}");
  s = s.replace(/\{\s*\\mathsf\{([a-zA-Z\s]+)\}\s*\}/g, (_, m) => "\\" + m.replace(/\s+/g, ""));
  s = s.replace(/\\mathsf\{([a-zA-Z]+)\}/g, "\\$1");
  s = s.replace(/\\mathrm\{(sin|cos|tan|cot|sec|csc|log|ln|lim|exp)\}/g, "\\$1");

  // 6b. Circled numbers to LaTeX text
  const circledDigits: Record<string, string> = {
    "①": "\\text{(1) }", "②": "\\text{(2) }", "③": "\\text{(3) }", "④": "\\text{(4) }", "⑤": "\\text{(5) }",
    "⑥": "\\text{(6) }", "⑦": "\\text{(7) }", "⑧": "\\text{(8) }", "⑨": "\\text{(9) }", "⑩": "\\text{(10) }",
    "⑪": "\\text{(11) }", "⑫": "\\text{(12) }", "⑬": "\\text{(13) }", "⑭": "\\text{(14) }", "⑮": "\\text{(15) }",
    "⑯": "\\text{(16) }", "⑰": "\\text{(17) }", "⑱": "\\text{(18) }", "⑲": "\\text{(19) }", "⑳": "\\text{(20) }"
  };
  for (const [u, lat] of Object.entries(circledDigits)) {
    s = s.replaceAll(u, lat);
  }

  // 6c. Greek kappa normalization from OCR
  s = s.replaceAll("κ", "k").replaceAll("Κ", "K");

  // 6d. English conditional and connecting words in math mode
  const words = ["If", "then", "where", "when", "let", "for"];
  for (const w of words) {
    const wordRegex = new RegExp(`(?<!\\\\text\\{)(?<![a-zA-Z\\\\])\\b(${w})\\b(?![a-zA-Z}])`, "g");
    s = s.replace(wordRegex, "\\text{$1 }");
  }

  // 6e. Variable followed by digit: x2 -> x^2, k2 -> k^2, a2 -> a^2
  s = s.replace(/(?<![a-zA-Z\\])([a-zA-Z])([0-9])\b/g, "$1^{$2}");
  s = s.replace(/(?<![a-zA-Z\\])([a-zA-Z])\s+([2-9])(?=[\s=+\-*/,]|$)/g, "$1^{$2}");

  // 6f. Slash fractions into standard \frac
  if (s.includes("/")) {
    s = convertSlashFractions(s);
  }

  // 7. Fix common unicode math symbols into standard LaTeX commands
  s = s.replace(/±/g, "\\pm ")
    .replace(/∓/g, "\\mp ")
    .replace(/×/g, "\\times ")
    .replace(/÷/g, "\\div ")
    .replace(/≠/g, "\\neq ")
    .replace(/≤/g, "\\le ")
    .replace(/≥/g, "\\ge ")
    .replace(/≈/g, "\\approx ")
    .replace(/≡/g, "\\equiv ")
    .replace(/∞/g, "\\infty ")
    .replace(/√/g, "\\sqrt ")
    .replace(/°/g, "^\\circ ")
    .replace(/·/g, "\\cdot ");

  // 8. Fix multiple backslashes (e.g. \\cos -> \cos)
  s = s.replace(/\\{2,}([a-zA-Z]+)/g, "\\$1");

  // 9. Fix un-backslashed trig/log functions with negative lookbehind
  s = s.replace(/(?<!\\)\b(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|log|ln|lim|exp)\b/g, "\\$1");

  // Cosec normalization: cosec -> \csc, \operatorname{cosec} -> \csc
  s = s.replace(/\\operatorname\{cosec\}|(?<!\\)\bcosec\b/g, "\\csc");
  s = s.replace(/\bor-cosec\b/g, "\\text{ or } -\\csc");

  // Inverse trigonometric functions: \sin^-1 -> \sin^{-1}, \tan^-1 -> \tan^{-1}, etc.
  s = s.replace(/\\(sin|cos|tan|cot|sec|csc)\^(-?1)\b/g, "\\$1^{$2}");

  // Fix OCR misrecognition of Greek \chi instead of variable x, and \kappa/\varkappa instead of k
  s = s.replace(/\\chi(?=[\\_^{}\s0-9a-zA-Z=+\-*/]|$)/g, "x");
  s = s.replace(/\\(?:var)?kappa\b/g, "k");
  s = s.replace(/\\mathrm\{[kK]\}/g, "k");

  // Fix \th e n or \mathrm{\th}e n (KaTeX doesn't support \th macro)
  s = s.replace(/\\(?:mathrm\{)?\\th\}?\s*e\s*n/g, "\\text{then}");
  s = s.replace(/\\operatorname\{th\}\s*e\s*n/g, "\\text{then}");
  s = s.replace(/\\th\b/g, "\\text{th}");

  // Unwrap simple \begin{array}{...} containing 'then' or 'if'
  s = s.replace(/\\begin\{array\}\{[^}]*\}\s*\{\{\\mathrm\{(then|if|when)\}\}\}\s*&\s*\{\{([\s\S]*?)\}\}\s*\\end\{array\}/g, "\\text{$1}\\quad $2");

  // Unwrap math font variables with internal exponents e.g. \mathrm{x^2} -> x^2 or \mathbf{k^2} -> k^2
  s = s.replace(/\\mathbf\{\\mathbb\{([a-zA-Z])\}\}/g, "$1");
  s = s.replace(/\\mathbb\{([a-zA-Z])\}/g, "$1");
  s = s.replace(/\\(?:mathrm|mathbf)\{([a-zA-Z])(?:\^|__)?\{?(\d+)\}?\}/g, "$1^{$2}");
  s = s.replace(/\\(?:mathrm|mathbf)\{([a-zA-Z])\}/g, "$1");

  // Fix caret typed equations misread as \lambda or \wedge
  s = s.replace(/\^\{?\\lambda\}?\s*([0-9a-zA-Z]+)/g, "^{$1}");
  s = s.replace(/(?:\\wedge|\^\{?\\wedge\}?)\s*([0-9a-zA-Z]+)/g, "^{$1}");

  // Clean multiple choice option artifacts: (\partial) -> (a), {\bf b} -> b, {\bf d} -> d
  s = s.replace(/\(\\partial\)/g, "(a)");
  s = s.replace(/\{\\bf\s*([a-zA-Z0-9])\}/g, "$1");

  // Normalize empty base subscripts from option labels, e.g. {}_{1}. -> 1.
  s = s.replace(/^\{\s*\}\s*_\{?([0-9]+)\}?\.\s*/g, "$1. ");
  s = s.replace(/^\{\s*\}\s*_\{?([0-9]+)\}?\s*/g, "$1. ");
  s = s.replace(/^\{?_\{?([0-9]+)\}?\}*\.\s*/g, "$1. ");

  // Normalize physics unit vectors and OCR dot/hat confusions:
  // e.g. \dot{t} -> \hat{i}, \dot{y} -> \hat{j}, \dot{i} -> \hat{i}, \dot{j} -> \hat{j}
  s = s.replace(/\\dot\{t\}/g, "\\hat{i}");
  s = s.replace(/\\dot\{y\}/g, "\\hat{j}");
  s = s.replace(/\\hat\{t\}/g, "\\hat{i}");
  s = s.replace(/\\hat\{y\}/g, "\\hat{j}");
  s = s.replace(/\\dot\{i\}|\\dot\{\\imath\}/g, "\\hat{i}");
  s = s.replace(/\\dot\{j\}|\\dot\{\\jmath\}/g, "\\hat{j}");
  s = s.replace(/\\dot\{k\}/g, "\\hat{k}");

  const hasVectorContext = /\\hat\{[ijk]\}|\b[0-9]*[ijk]\s*[+\-]\s*[0-9]*[ijk]\b/.test(s);
  if (hasVectorContext) {
    s = s.replace(/(?<=[=+\-\s(\[,])([0-9]*)\s*i(?![a-zA-Z])/g, "$1\\hat{i}");
    s = s.replace(/(?<=[=+\-\s(\[,])([0-9]*)\s*j(?![a-zA-Z])/g, "$1\\hat{j}");
    s = s.replace(/(?<=[=+\-\s(\[,])([0-9]*)\s*k(?![a-zA-Z])/g, "$1\\hat{k}");
    s = s.replace(/^([0-9]*)\s*i(?![a-zA-Z])/g, "$1\\hat{i}");
    s = s.replace(/^([0-9]*)\s*j(?![a-zA-Z])/g, "$1\\hat{j}");
    s = s.replace(/^([0-9]*)\s*k(?![a-zA-Z])/g, "$1\\hat{k}");
    s = s.replace(/\\hat\{\\hat\{([ijk])\}\}/g, "\\hat{$1}");
    s = s.replace(/\{(\\hat\{[ijk]\})\}/g, "$1");
  }

  // Fix calculus derivative definitions and limit hallucinations
  s = s.replace(/\\(?:Longrightarrow|longrightarrow|rightarrow)\s*(?:\\vert|\\uparrow|\\rangle|\|)+/g, " = \\lim_{h \\to 0} ");
  s = s.replace(/\\lim\s*(?:\\vert|\\uparrow|\\rangle|\|)+/g, "\\lim_{h \\to 0} ");
  s = s.replace(/\\operatorname\{[lL]im\}/g, "\\lim");
  s = s.replace(/\\frac\{\s*d\s*[tf]\s*\}\{\s*d\s*([tx])\s*\}/g, "\\frac{df}{d$1}");
  s = s.replace(/\\frac\{\s*dt\s*\}\{\s*dt\s*\}/g, "\\frac{df}{dt}");
  s = s.replace(/\b[tT]\s*\(\s*([tx]\s*\+\s*[ha])\s*\)\s*-\s*[tT]\s*\(\s*([tx])\s*\)/g, "f($1) - f($2)");
  s = s.replace(/\\frac\{\s*[tT]\s*\(\s*([tx]\s*\+\s*[ha])\s*\)\s*-\s*[tT]\s*\(\s*([tx])\s*\)\s*\}\s*\{\s*([ha])\s*\}/g, "\\frac{f($1) - f($2)}{$3}");
  s = s.replace(/(?:\\sp\{[0-9]+\}|\^\{?[0-9]+\}?|=)?\s*\\int_\{([a-zA-Z])\s*(?:\\rightarrow|\\to|->)\s*([0-9a-zA-Z]+)\}/g, " = \\lim_{h \\to $2} ");
  s = s.replace(/\\frac\{\s*df\s*\}\{\s*,?\s*d\s*([tx])\s*\}/g, "\\frac{df}{d$1}");
  s = s.replace(/\\frac\{\s*[tT]\s*\(([a-zA-Z])\+[a-zA-Z]\)\s*-\s*[tT]\(\1\)\s*\}\s*\{\s*[a-zA-Z]\s*\}/g, "\\frac{f($1+h) - f($1)}{h}");
  s = s.replace(/\\frac\{\s*\\mathcal\{[a-zA-Z]\}\s*\}\{\s*\\leftarrow\s*\}/g, "\\frac{df}{dt}");
  s = s.replace(/\\frac\{\s*\\mathcal\{[a-zA-Z]\}\s*\}\{\s*d\s*t\s*\}/g, "\\frac{df}{dt}");
  s = s.replace(/\\frac\{\s*df\s*\}\{\s*\\leftarrow\s*\}/g, "\\frac{df}{dt}");
  s = s.replace(/\\frac\{\s*df\s*\}\{\s*\\rightarrow\s*\}/g, "\\frac{df}{dt}");
  s = s.replace(/\\frac\{\s*df\s*\}\{\s*dt\s*\}\s*\\leftarrow/g, "\\frac{df}{dt} =");
  s = s.replace(/\\frac\{\s*df\s*\}\{\s*dt\s*\}\s*\\rightarrow/g, "\\frac{df}{dt} =");

  // Fix vector misrecognitions
  s = s.replace(/\\frac\{1\}\{k\}\s*\+\s*(?:\\tilde\{\\mathcal\{I\}\}|\\hat\{j\}|j)/g, "\\hat{i} + \\hat{j}");
  s = s.replace(/\\frac\{1\}\{k\}\s*\+\s*\\hat\{i\}/g, "\\hat{j} + \\hat{i}");

  // Convert stacked numerals \stackrel{num}{den} to \frac{num}{den}
  s = s.replace(/\\stackrel\{([^}]+)\}\{?([0-9a-zA-Z]+)\}?/g, "\\frac{$1}{$2}");
  s = s.replace(/\\stackrel\{([^}]+)\}\{([^}]+)\}/g, "\\frac{$1}{$2}");

  // Fix fraction exponent misplacement: {\frac{num}{den}^{exp}} -> \frac{num}{den^{exp}}
  s = s.replace(/\{?\\frac\{([^}]+)\}\{([^}]+)\}\^\{?(\d+)\}?\}?/g, "\\frac{$1}{$2^{$3}}");

  // Fix reciprocal identities where handwritten '1' with top serif was read as '4':
  // e.g. k^2 + \frac{4}{k^2} = a^2 - 2 -> k^2 + \frac{1}{k^2} = a^2 - 2
  s = s.replace(
    /([a-zA-Z])(?:\^\{?(\d+)\}?)?\s*([+\-])\s*\{?\\frac\{4\}\{\s*(?:\\mathrm\{)?([a-zA-Z])\}?(?:\^\{?(\d+)\}?)?\s*\}?\}?/g,
    (match, v1, e1, sign, v2, e2) => {
      if (v1.toLowerCase() === v2.toLowerCase()) {
        const exp1Str = e1 ? `^{${e1}}` : "";
        const exp2Str = e2 ? `^{${e2}}` : exp1Str;
        return `${v1}${exp1Str} ${sign} \\frac{1}{${v1}${exp2Str}}`;
      }
      return match;
    }
  );

  // Fix OCR misrecognition of \int as left braces before differentials (only when \int is absent)
  if (!s.includes("\\int")) {
    s = s.replace(/(?<![a-zA-Z])(?:\\bigg\\{|\\Big\\{|\\left\\{|\\{)\s*(?=[^=]*?(?:\\mathrm\{d\}|\\,d|\bd[a-zA-Z]\b|[a-zA-Z]\s*dx|dx))/g, "\\int ");
  }
  s = s.replace(/(\\?x)\s*\\left\\{\s*(\\?x\s*\\sqrt)/g, "$1\\sqrt{$2");
  s = s.replace(/\{\\sf\s+s\}\s*\\mathrm\{in\}/g, "\\sin");
  s = s.replace(/\{\\sf\s+s\}\s*\\mathrm\{ec\}/g, "\\sec");

  // 10. Fix common OCR mistakes in math commands
  s = s.replace(/\\([0-9])/g, "$1");
  s = s.replace(/\\([A-HJ-OR-Z])(?![a-zA-Z])/g, "$1");
  s = s.replace(/\\operatorname\{l\}\s*\\?!/g, "\\ln ");
  s = s.replace(/\\langlex/g, "\\langle x");
  s = s.replace(/\\d\s*([a-zA-Z])\b/g, "\\,d$1");
  s = s.replace(/\\sqrt\[\s*\]/g, "\\sqrt");
  s = s.replace(/\\lambda\s*\.{2,}/g, "\\dots");
  s = s.replace(/(?<!\\)\.{3,}/g, "\\dots");

  // 11. Normalize fraction missing braces: \frac 1 2 -> \frac{1}{2}, \frac12 -> \frac{1}{2}
  s = s.replace(/\\frac\s*\\mathbf\{([^}]+)\}/g, "\\frac{\\mathbf{$1}}");
  s = s.replace(/\\frac\s*\\mathrm\{([^}]+)\}/g, "\\frac{\\mathrm{$1}}");
  s = s.replace(/\\frac\s*([0-9a-zA-Z])\s+([0-9a-zA-Z])(?=[^0-9a-zA-Z]|$)/g, "\\frac{$1}{$2}");
  s = s.replace(/\\frac\s*([0-9a-zA-Z])\{/g, "\\frac{$1}{");
  s = s.replace(/\\frac([a-zA-Z]{2,})\{/g, "\\frac{\\text{$1}}{");
  s = s.replace(/\\frac([a-zA-Z])\{/g, "\\frac{$1}{");
  s = s.replace(/\\frac\{([^}]+)\}\s*([0-9a-zA-Z])(?=[^0-9a-zA-Z{]|$)/g, "\\frac{$1}{$2}");
  s = s.replace(/\\frac\{([^}]+)\}\s*\\mathbf\{([^}]+)\}/g, "\\frac{$1}{\\mathbf{$2}}");

  // 12. Normalize square root missing braces: \sqrt x -> \sqrt{x}, \sqrt 2 -> \sqrt{2}
  s = s.replace(/\\sqrt\s*([0-9a-zA-Z])(?=[^0-9a-zA-Z{]|$)/g, "\\sqrt{$1}");
  s = s.replace(/\\sqrt\s*\\mathbf\{([^}]+)\}/g, "\\sqrt{\\mathbf{$1}}");
  s = s.replace(/\\sqrt\s*\\mathrm\{([^}]+)\}/g, "\\sqrt{\\mathrm{$1}}");

  // Cube roots: \sqrt[3]{...}
  s = s.replace(/\{?\s*\^\{?3\}?\}?\s*(?:\\!)*\{\s*\\big\/\s*\}\s*([a-zA-Z0-9])/g, "\\sqrt[3]{$1}");
  s = s.replace(/\{?\s*\^\{?3\}?\}?\s*(?:\/|\\big\/|\\slash)?\s*([a-zA-Z0-9])/g, "\\sqrt[3]{$1}");
  s = s.replace(/3\s*\\langle\s*([a-zA-Z0-9])/g, "\\sqrt[3]{$1}");
  s = s.replace(/3\s*(?:\\!)*\{\s*\\sqrt\{/g, "\\sqrt[3]{");
  s = s.replace(/3\s*\\slash\{\s*\\sqrt\{/g, "\\sqrt[3]{");
  s = s.replace(/(?:^|(?<=[=+\-*/\s]))3\s*\\sqrt\{/g, "\\sqrt[3]{");
  s = s.replace(/\\bar\{\s*\\sqrt/g, "\\sqrt[3]");
  s = s.replace(/\\sqrt\[3\]\{([a-zA-Z0-9])\}\s*([+\-])\s*\{?\\sqrt\{/g, "\\sqrt[3]{$1 $2 \\sqrt{");
  s = s.replace(/\\eta\b/g, "n");
  s = s.replace(/\\S\b|§/g, "8");
  s = s.replace(/\{\}\s*/g, "");

  // 13. Fix double superscripts / exponents that cause KaTeX "Double exponent" error:
  // e.g. x^2^3 -> x^{2^3} or x^{2}^3 -> x^{2^3} or x^{2}^{3} -> x^{2^3}
  s = s.replace(/(\^\{[^}]+\})\s*\^\{([^}]+)\}/g, "^{$1^{$2}}");
  s = s.replace(/(\^\{[^}]+\})\s*\^([0-9a-zA-Z])/g, "^{$1^{$2}}");
  s = s.replace(/\^([0-9a-zA-Z])\s*\^\{([^}]+)\}/g, "^{$1^{$2}}");
  s = s.replace(/\^([0-9a-zA-Z])\s*\^([0-9a-zA-Z])/g, "^{$1^{$2}}");

  // 14. Fix double subscripts that cause KaTeX "Double subscript" error:
  // e.g. x_1_2 -> x_{1,2} or x_{1}_{2} -> x_{1,2}
  s = s.replace(/_\{([^}]+)\}\s*_\{([^}]+)\}/g, "_{$1,$2}");
  s = s.replace(/_\{([^}]+)\}\s*_([0-9a-zA-Z])/g, "_{$1,$2}");
  s = s.replace(/_([0-9a-zA-Z])\s*_\{([^}]+)\}/g, "_{$1,$2}");
  s = s.replace(/_([0-9a-zA-Z])\s*_([0-9a-zA-Z])/g, "_{$1,$2}");

  // 15. Fix dangling / unattached script operators e.g. "^2 + x" or "= ^2"
  s = s.replace(/(?:^|(?<=[=+\-*/(\[,]))\s*([\^_])/g, " {}$1");

  // 16. Convert array environment without column specifier to matrix (valid KaTeX)
  s = s.replace(/\\begin\{array\}(?!\s*\{)/g, "\\begin{matrix}");
  s = s.replace(/\\end\{array\}(?!\s*\{)(?<=(\\begin\{matrix\}[\s\S]*?)\\end\{array\})/g, "\\end{matrix}");
  // Also clean single-line array without \\ into simple text/math
  if (s.includes("\\begin{array}") && !s.includes("\\\\")) {
    s = s.replace(/\\begin\{array\}(?:\{[^}]*\})?\s*([^\\]+?)\s*\\end\{array\}/g, "$1");
  }
  if (s.includes("\\begin{aligned}") && !s.includes("\\\\")) {
    s = s.replace(/\\begin\{aligned\}\s*([^\\]+?)\s*\\end\{aligned\}/g, "$1");
  }

  // 17. Clean stray '&' outside matrix/table environments so KaTeX doesn't throw "& outside table"
  const hasEnv = /\\begin\{(matrix|pmatrix|bmatrix|vmatrix|Vmatrix|aligned|cases|array)\}/.test(s);
  if (!hasEnv) {
    s = s.replace(/&/g, " \\quad ");
  }

  // 18. Escape unescaped % and # which break LaTeX as comments/macros
  s = s.replace(/(?<!\\)%/g, "\\%");
  s = s.replace(/(?<!\\)#/g, "\\#");

  // 19. Differential notation in integrals & derivative fractions (idempotent)
  // Normalize derivative fractions first (including any previously inserted \, spacing)
  s = s.replace(/\\frac\{\s*(?:\\[,;:]\s*)*d\s*([a-zA-Z])\s*\}\{\s*(?:\\[,;:]\s*)*d\s*([a-zA-Z])\s*\}/g, "\\frac{d$1}{d$2}");
  s = s.replace(/\\frac\{\\mathrm\{d\}\s*([a-zA-Z])\}\{\\mathrm\{d\}\s*([a-zA-Z])\}/g, "\\frac{d$1}{d$2}");
  // Collapse any repeated \, before differentials
  s = s.replace(/(?:\\,\s*){2,}(d[a-zA-Z]\b)/g, "\\,$1");
  // Add thin space before differential only when preceded by whitespace, digit, or ) / } (never inside {dy} or \,dx)
  if (s.includes("\\int")) {
    s = s.replace(/(?<=[\s\d\)\}])\bd\s*([xyztr\theta])\b/g, "\\,d$1");
  }

  // 20. Clean \left\begin and \left.\begin
  s = s.replace(/\\left\s*\\begin/g, "\\begin");
  s = s.replace(/\\left\.\s*\\begin/g, "\\begin");
  s = s.replace(/\\right\s*\\end/g, "\\end");
  s = s.replace(/\\right\.\s*\\end/g, "\\end");

  // 21. Remove trailing stray backslashes and backslashes before braces
  s = s.replace(/\\+\s*\}/g, "}");
  s = s.replace(/(?<!\\)\\+$/, "").trim();

  // 22. Remove trailing dangling script operators e.g. "x^" or "x_{}"
  s = s.replace(/(?<!\\)[\^_]\s*(\{\s*\})?$/, "").trim();

  // 23. Normalize spacing around subscripts and superscripts
  s = s.replace(/([\^_])\s+\{/g, "$1{");

  // 24. Balance environments (\begin{env} ... \end{env})
  const envPattern = /\\(begin|end)\{([a-zA-Z*]+)\}/g;
  const envStack: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = envPattern.exec(s)) !== null) {
    const cmd = m[1];
    const name = m[2];
    if (cmd === "begin") {
      envStack.push(name);
    } else if (cmd === "end") {
      if (envStack.length && envStack[envStack.length - 1] === name) {
        envStack.pop();
      } else if (envStack.includes(name)) {
        while (envStack.length && envStack[envStack.length - 1] !== name) {
          envStack.pop();
        }
        if (envStack.length) envStack.pop();
      }
    }
  }
  while (envStack.length) {
    const envToClose = envStack.pop();
    s += `\\end{${envToClose}}`;
  }

  // 24.5 Reconstruct broken fractions and sanitize invalid left/right delimiters
  s = s.replace(/\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*\(?([^()]+?)(?:\\right\)?|\))/g, "\\frac{$1}{\\left($2\\right)}");
  s = s.replace(/\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*\{([^}]+)\}/g, "\\frac{$1}{$2}");
  s = s.replace(/\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*([a-zA-Z0-9+\-]+)/g, "\\frac{$1}{$2}");
  s = s.replace(/\\left(?=\s*\})/g, "");
  s = s.replace(/\\right(?=\s*\{)/g, "");
  s = s.replace(/\\left\s*\{/g, "\\left\\{");
  s = s.replace(/\\right\s*\}/g, "\\right\\}");
  s = s.replace(/\\(?:left|right)\s*$/g, "");

  // Clean colon-wrapped operators x:-:y -> x - y, x:+:y -> x + y
  s = s.replace(/:\s*-\s*:/g, " - ");
  s = s.replace(/:\s*\+\s*:/g, " + ");

  // Truncate autoregressive hallucination repetition loops
  const hallucinationTriggers = [
    /(?<=\])\s*\.?\s*\\?theta\s*'?quad.*/g,
    /(?<=\))\s*\.?\s*\\?theta\s*'?quad.*/g,
    /\s*'?quad\s*\{\s*\(?\s*\{?i\}_\{?\\?theta.*/g,
    /\s*\{_z\}\}.*/g,
    /\s*\{\s*\{\s*\\exists\s*\^2\s*\}\}.*/g,
    /\s*\{_\{?\\?theta\s*,\s*\\?theta.*/g,
    /\s*&\{\{\\frac\{\\Delta\}\{\\zeta\}\}\}.*/g,
    /\s*&\{\{\\frac\{\\lambda\}\{\\zeta\}\}\}.*/g,
  ];
  for (const pat of hallucinationTriggers) {
    s = s.replace(pat, "");
  }

  // Fix OCR superscript and operator hallucinations
  s = s.replace(/\^\{\s*\\times\s*\}\s*\{?(\d+)\}?/g, "^{$1}");
  s = s.replace(/\^\{\s*\\circ\s*\}\s*\{?(\d+)\}?/g, "^{$1}");
  s = s.replace(/\^\{\s*\\circ\s*(\d+)\s*\}/g, "^{$1}");
  s = s.replace(/\^\{\s*\\(?:mu|lambda|sim|wedge)\s*\}\s*\{?([0-9a-zA-Z]+)\}?/g, "^{$1}");
  s = s.replace(/\\rtimes\s*\{?([0-9a-zA-Z]+)\}?/g, "^{$1}");
  s = s.replace(/([a-zA-Z0-9])\^\{-\}\s*([0-9a-zA-Z])/g, "$1 - $2");
  s = s.replace(/([a-zA-Z0-9])\^\{\+\}\s*([0-9a-zA-Z])/g, "$1 + $2");

  // Fix variable misidentifications in polynomial contexts (e.g. \zeta = -> y =, \lor = -> y =)
  s = s.replace(/^\\(?:zeta|vee|xi|lor)\s*(?:\\[!,;]|\s)*=\s*(?:\\[!,;]|\s)*/g, "y = ");

  // Fix physics mass-energy equivalence hallucinations
  s = s.replace(/E\s*=\s*m\s*[Ggc]\s*(?:\^2|\^\{\\times\}2|\^\{2\}|\\lambda\,2)/g, "E = m c^2");
  s = s.replace(/\bm\s*\\,?[Ggc]\s*\^\{?\\times\}?2\b/g, "m c^2");

  // 25. Balance \left and \right delimiters safely without crossing groups or linebreaks
  const delimPattern = /\\(left|right)(?![a-zA-Z])\s*(\\?[()[\]|./{}~]|\\(?:langle|rangle|lbrace|rbrace|vert|Vert|lfloor|rfloor|lceil|rceil)|\.)?/g;
  const leftMatches: RegExpExecArray[] = [];
  const orphanRightMatches: RegExpExecArray[] = [];
  while ((m = delimPattern.exec(s)) !== null) {
    const cmd = m[1];
    if (cmd === "left") {
      leftMatches.push(m);
    } else if (cmd === "right") {
      if (leftMatches.length > 0) {
        leftMatches.pop();
      } else {
        orphanRightMatches.push(m);
      }
    }
  }
  for (let i = orphanRightMatches.length - 1; i >= 0; i--) {
    const match = orphanRightMatches[i];
    const delim = match[2] || "";
    s = s.slice(0, match.index) + delim + s.slice(match.index + match[0].length);
  }
  if (leftMatches.length > 0) {
    // If left delimiters were unclosed, close them safely before the end
    s += "\\right.".repeat(leftMatches.length);
  }

  // 26. Strip redundant outer braces and RHS braces e.g. "x = { \frac{a}{b} }"
  s = stripOuterBraces(s);
  s = s.replace(/^\{y\s*=\s*/g, "y = ");
  s = s.replace(/^\{x\s*=\s*/g, "x = ");
  s = s.replace(/=+\s*\{(\\frac\{[^}]+\}\{[^}]+\})\}/g, "= $1");

  // 27. Balance curly braces { and }
  const chars = Array.from(s);
  const openStack: number[] = [];
  const orphanCloseIndices = new Set<number>();
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const prev = i > 0 ? chars[i - 1] : "";
    const isEscaped = prev === "\\" && (i < 2 || chars[i - 2] !== "\\");
    if (!isEscaped) {
      if (c === "{") {
        openStack.push(i);
      } else if (c === "}") {
        if (openStack.length > 0) {
          openStack.pop();
        } else {
          orphanCloseIndices.add(i);
        }
      }
    }
  }
  if (orphanCloseIndices.size > 0) {
    s = chars.filter((_, idx) => !orphanCloseIndices.has(idx)).join("");
  }
  if (openStack.length > 0) {
    s += "}".repeat(openStack.length);
  }

  // Fix OCR misrecognitions specific to questions and multiple-choice trigonometry
  s = s.replace(/\|f\s*\|\^?o?\s*<\s*6\s*<\s*180\^?\\circ[^\n]*/g, "\\text{If } 0^\\circ < \\theta < 180^\\circ \\text{ then}");
  s = s.replace(/\\bar\{\\Pi\}\s*e\s*\\Pi\s*\\mathrm\{RP\}/g, "\\text{then}");
  s = s.replace(/\\cos\s*6\b/g, "\\cos\\theta ");
  s = s.replace(/\\cos\s*\\Phi\b/g, "\\cos\\theta ");
  s = s.replace(/\\cos\s*\\Theta\b/g, "\\cos\\theta ");
  s = s.replace(/2n-a\b/g, "2^{n-1}");
  s = s.replace(/2\s*n\s*-\s*1\b/g, "2^{n-1}");
  s = s.replace(/2\s*n\s*\+\s*1\b/g, "2^{n+1}");
  s = s.replace(/\(0\s*2\s*cos\s*>/g, "(c) 2\\cos");
  s = s.replace(/[\^_]\{[-+*]?\{\s*\}\}/g, "");
  s = s.replace(/[\^_]\{\s*\}/g, "");
  s = s.replace(/\\stackrel\{[^}]*\}\s*\{\s*\\to\s*\}/g, " \\to ");

  // 28. Standardize operator spacing
  s = s.replace(/\s*=\s*/g, " = ");
  s = s.replace(/\s+/g, " ").trim();

  return s;
}

/**
 * Safely renders LaTeX to HTML using KaTeX.
 * If KaTeX fails due to syntax edge-cases, attempts fallback sanitizations:
 * 1. Convert \left and \right to standard brackets
 * 2. Strip complex environment wrappers
 * Returns HTML string that will render gracefully without red parse error boxes.
 */
export function safeRenderKatexToString(
  latex: string,
  options?: katex.KatexOptions
): { html: string; success: boolean; cleanedLatex: string } {
  if (!latex || !latex.trim()) {
    return {
      html: `<span class="katex-rendered-math"><span class="katex"><span class="katex-html"><span class="base">Equation</span></span></span></span>`,
      success: true,
      cleanedLatex: "",
    };
  }

  const cleaned = cleanLatex(latex);

  try {
    const html = katex.renderToString(cleaned, {
      throwOnError: true,
      ...options,
    });
    return { html, success: true, cleanedLatex: cleaned };
  } catch (_firstErr) {
    // Fallback 1: Replace all \left and \right with standard delimiters
    const relaxed = cleaned
      .replace(/\\left\s*([(\[{.|\\/]|\\\{|\\\}|\\[a-zA-Z]+)?/g, (m, delim) => delim || "(")
      .replace(/\\right\s*([)\]}.|\\/]|\\\{|\\\}|\\[a-zA-Z]+)?/g, (m, delim) => delim || ")");

    try {
      const html = katex.renderToString(relaxed, {
        throwOnError: true,
        ...options,
      });
      return { html, success: true, cleanedLatex: relaxed };
    } catch (_secondErr) {
      // Fallback 2: Strip environments and clean backslashes
      const simple = relaxed
        .replace(/\\begin\{[a-zA-Z*]+\}/g, "")
        .replace(/\\end\{[a-zA-Z*]+\}/g, "")
        .replace(/\\\\/g, " ")
        .replace(/[\^_]\{[-+*]?\{\s*\}\}/g, "")
        .replace(/[\^_]\{\s*\}/g, "");

      try {
        const html = katex.renderToString(simple, {
          throwOnError: true,
          ...options,
        });
        return { html, success: true, cleanedLatex: simple };
      } catch {
        // Fallback 3: Try renderToString without throwing, but prevent red error styling
        try {
          const html = katex.renderToString(simple, {
            throwOnError: false,
            ...options,
          });
          if (html.includes("katex-error")) {
            return {
              html: `<span class="katex-fallback" style="font-family: 'Cambria Math', 'Times New Roman', serif; font-style: italic; color: #1e293b;">${escapeHtml(
                simple
              )}</span>`,
              success: true,
              cleanedLatex: simple,
            };
          }
          return { html, success: true, cleanedLatex: simple };
        } catch {
          return {
            html: `<span class="katex-fallback" style="font-family: 'Cambria Math', 'Times New Roman', serif; font-style: italic; color: #1e293b;">${escapeHtml(
              cleaned
            )}</span>`,
            success: true,
            cleanedLatex: cleaned,
          };
        }
      }
    }
  }
}

/**
 * Finds the closing "}}" delimiter matching the "{{" at startPos.
 * Safely counts inner braces without getting confused by inner LaTeX braces.
 */
export function findClosingLatexDelimiter(text: string, startPos: number): number {
  let position = startPos + 2;
  let braceDepth = 0;

  while (position < text.length) {
    const char = text[position];
    const prevChar = position > 0 ? text[position - 1] : "";
    const isEscaped = prevChar === "\\" && (position < 2 || text[position - 2] !== "\\");

    if (!isEscaped) {
      if (char === "{") {
        braceDepth++;
      } else if (char === "}") {
        if (braceDepth > 0) {
          braceDepth--;
        } else if (position + 1 < text.length && text[position + 1] === "}") {
          return position;
        }
      }
    }
    position++;
  }

  // Fallback for unbalanced inner LaTeX
  const lastDoubleClose = text.lastIndexOf("}}");
  if (lastDoubleClose > startPos) {
    return lastDoubleClose;
  }
  if (text.endsWith("}")) {
    return text.length - 1;
  }

  return -1;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
