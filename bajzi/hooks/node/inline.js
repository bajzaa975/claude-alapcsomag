'use strict';
// Shell words, not substrings: quoted arguments are data unless an interpreter consumes them.
// This is a bounded literal recognizer, not a shell or language evaluator.
const PROGRAM = /^(?:python(?:3(?:\.\d+)?)?|py|node|perl|ruby)$/i;
const base = s => (s || '').split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i, '').toLowerCase();
function executable(words) {
  let i = 0;
  while (i < words.length) {
    const w = base(words[i]);
    if (/^\w+=/.test(words[i]) || /^(?:nohup|exec|command|time|if|elif|then|else|while|until|do|!|\{)$/.test(w)) { i++; continue; }
    if (!/^(?:env|timeout|sudo|nice|xargs)$/.test(w)) break;
    i++;
    while (words[i]?.startsWith('-')) {
      const flag = words[i++];
      if (flag === '--') break;
      if (/^(?:-k|-s|-u|--kill-after|--signal|--unset|--user|--adjustment)$/.test(flag) ||
          (w === 'sudo' && /^(?:-[gChpTrt]|--group)$/.test(flag)) ||
          (w === 'xargs' && /^(?:-[adEILnPs]|--(?:arg-file|delimiter|max-lines|max-args|max-procs|max-chars|process-slot-var))$/.test(flag)) || (w === 'nice' && flag === '-n')) i++;
    }
    if (w === 'timeout') i++;
  }
  return words.slice(i);
}

// Keep stdin at its redirection, not at the end of a pipeline. Index possible
// terminators once so a series of unmatched shifts cannot rescan the entire input.
function headers(cmd, bodies) {
  if (!cmd.includes('<<')) return cmd;
  const lines = cmd.split('\n'), out = [], ends = new Map();
  for (let i = lines.length - 1; i >= 0; i--) {
    const key = lines[i].trim();
    if (!/^\w{1,128}$/.test(key)) continue;
    if (!ends.has(key)) ends.set(key, []);
    ends.get(key).push(i);
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /(?<!<)<<-?(?!<)[ \t]*(['"]?)([A-Za-z_]\w{0,127})\1(?!\w)/.exec(line);
    if (!m) { out.push(line); continue; }
    const before = line.slice(0, m.index), matches = ends.get(m[2]);
    while (matches?.length && matches.at(-1) <= i) matches.pop();
    const end = matches?.at(-1) ?? lines.length;
    if (/['"]$/.test(before) || (end === lines.length && !/(?:^|[;&|])\s*(?:cat|python3?|py|node|ruby|perl|ssh)\s+[^#'";]*$/.test(before))) {
      out.push(line); continue;
    }
    const id = bodies.push(lines.slice(i + 1, end).join('\n'));
    out.push(`${before} \0${id} ${line.slice(m.index + m[0].length)}`);
    i = end;
  }
  return out.join('\n');
}

// A named script consumes data, not source. Leave unfamiliar options to the net.
function source(args, stdin) {
  for (const [i, a] of args.entries()) {
    if (/^(?:<<<|-c|-e|-E|--eval)$/.test(a)) return args[i + 1];
    if (/^(?:<<<|--eval=|-[ce])./.test(a)) return a.replace(/^(?:<<<|--eval=|-[ce])/, '');
    if (a === '-') return stdin;
    if (!a.startsWith('-') && !/^\d*>&\d+$/.test(a)) return null;
  }
  return stdin;
}

const absolute = p => /^(?:\/|[a-z]:[\\/])/i.test(p);
// Count calls, not programs: one allowed note must not hide a second, missed write.
function calls(text) {
  const writes = /\b(?:write_text|write_bytes|(?:writeFile|appendFile|copyFile)(?:Sync)?|createWriteStream|File\.write|file_put_contents|shutil\.(?:copy\w*|move)|os\.(?:rename|replace))\s*\(/g;
  const opens = /(?:(?<!\b(?:io|codecs|gzip|Image|File|builtins))\.open\s*\(\s*|\bopen\s*\((?:(?!\bopen\b)[^;])*?[,=]\s*)\\?['"][rbt]*[wax+][rwaxbt+]*\\?['"]/g;
  return (text.match(writes)?.length || 0) + (text.match(opens)?.length || 0);
}
function inspect(cmd, cwd, accept, depth = 0) {
  const bodies = [], seen = { calls: 0 };
  const text = headers(cmd, bodies);
  let words = [], dir = cwd, piped = false, warn = false, examples, substitution = false, pending = false;
  const tokens = /[ \t\r]+|\d*>&\d+|&&|\|\||[;\n|&()]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|`[^`]*`|[^ \t\r\n;|&()"'`]+|["'`]/g;
  let gap = true, comment = false;
  for (const [part] of (text + '\n').matchAll(tokens)) {
    if (part === '\n') comment = false;
    if (comment || (gap && part.startsWith('#'))) { comment = true; continue; }
    if (/^[ \t\r]/.test(part)) { gap = true; continue; }
    if (!/^(?:[;\n|&()]|&&|\|\|)$/.test(part)) {
      if (part[0] !== "'" && /\$\(|`/.test(part)) {
        substitution = true;
        if (depth < 4) for (const m of part.matchAll(/(?<!\\)(?:\$\(([^()]*)\)|`([^`]*)`)/g)) {
          if (inspect(m[1] ?? m[2], null, accept, depth + 1)) return 'r2-claude-p';
        }
      }
      const val = part.startsWith('"') ? part.slice(1, -1).replace(/\\(["\\$`])/g, '$1') : part.startsWith("'") ? part.slice(1, -1) : part;
      if (gap) words.push(val); else words[words.length - 1] += val;
      gap = false;
      continue;
    }
    const marker = words.find(a => a.startsWith('\0'));
    const [exe, ...args] = executable(words.filter(a => !a.startsWith('\0')));
    const op = base(exe), stdin = marker && bodies[Number(marker.slice(1)) - 1];
    if (/^(?:[&()]|\|\|)$/.test(part) || words.includes('{') || /^(pushd|popd)$/.test(op)) dir = null;
    if (op === 'cd') {
      const p = args[0];
      dir = dir && words.length === 2 && /^[\w./-]+$/.test(p) && p !== '-' && part !== '|' && !piped
        ? absolute(p) ? p : `${dir}/${p}` : null;
      if (dir?.length > 4096) dir = null;
    } else if (op === 'claude' && !/^(?:plugin|mcp)$/.test(args[0]) && args.some(a => /^(?:-p|--print)(?:=|$)/.test(a))) {
      // The sole night-run recovery form (skills/night-run/render/allowlist.md).
      if (!/^claude[ \t]+-p[ \t]+--resume[ \t]+[A-Za-z0-9_-]{1,128}$/.test(cmd.trim())) return 'r2-claude-p';
    } else if (depth < 4 && /^(?:ba|da|z|k)?sh$/.test(op)) {
      const i = args.findIndex(a => /^-[a-z]*c[a-z]*$/i.test(a));
      if (i >= 0 && args[i + 1] && inspect(args[i + 1], null, accept, depth + 1)) return 'r2-claude-p';
    } else if (op === 'cat' && stdin && part !== '|') {
      seen.calls += calls(stdin);
    } else if (dir && !piped && !substitution && exe === words[0] && PROGRAM.test(op)) {
      const body = source(args, stdin);
      if (body) {
        const result = writes(body, op, dir, accept, seen);
        pending ||= result === 'deny';
        warn ||= result === 'warn';
      }
    }
    if (pending && part !== '&&' && part !== '|') return part === '&' || part === '||' ? { warn: 'r2-inline' } : 'r2-inline';
    if (words.length) examples = examples !== false && (/^(?:grep|rg|cat|gpt|glm|claude)$/.test(op) ||
      (op === 'git' && /^(commit|log)$/.test(args[0])) || (op === 'echo' && !substitution) ||
      (PROGRAM.test(op) && /\.(?:py|js|rb|pl)$/.test(args[0])));
    piped = part === '|'; substitution = false;
    words = []; gap = true;
  }
  if (depth || examples) return null;
  if (warn) return { warn: 'r2-inline' };
  if (/\bclaude\b(?:(?!\bclaude\b)[^;|&\n])*?\s(?:-p|--print)\b/i.test(cmd)) return { warn: 'r2-claude-p' };
  if (/\b(?:python3?|py|node|perl|ruby|php)\b/i.test(cmd) && calls(cmd) > seen.calls) return { warn: 'r2-inline' };
  return null;
}

// Lex comments and strings in the program's language. In JS a slash following an
// expression opener can begin a regex, whose quotes are not string delimiters.
const SCRIPT = /#[^\n]*|'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*"|[$\w]+|==|[^\s]/g;
const JS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*"|`(?:[^`\\]|\\[\s\S])*`|[$\w]+|==|[^\s]/g;
const REGEX = /\/(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
const literal = s => /^['"`]/.test(s) && !/\$[\w{(]|#\{|\\[^'"\\]|'''|"""/.test(s) ? s.slice(1, -1).replace(/\\(['"\\])/g, '$1') : null;
function argsOf(t, start) {
  const args = [];
  let depth = 0, pos = start + 1;
  for (let i = pos; i < Math.min(start + 256, t.length); i++) {
    if (!depth && [',', ')', ']'].includes(t[i])) {
      args.push(t.slice(pos, i));
      if (t[i] !== ',' || args.length === 64) break;
      pos = i + 1;
    } else if (/^[(\[{]$/.test(t[i])) depth++;
    else if (/^[)\]}]$/.test(t[i])) depth--;
  }
  return args;
}
function writes(body, op, dir, accept, seen) {
  const t = [], breaks = new Set(), lexer = op === 'node' ? JS : SCRIPT;
  lexer.lastIndex = 0;
  let m, end = 0;
  while ((m = lexer.exec(body))) {
    const s = m[0];
    if (/^(?:#|\/\/|\/\*|['"`])/.test(s) && s.lastIndexOf(')') > s.lastIndexOf('(')) seen.calls += calls(s);
    if (op === 'node' ? /^(?:\/\/|\/\*)/.test(s) : s.startsWith('#')) continue;
    if (body.slice(end, m.index).includes('\n')) breaks.add(t.length);
    if (s === '/' && op === 'node' && (!t.length || /^(?:[=(,:;!\[{]|return)$/.test(t.at(-1)))) {
      REGEX.lastIndex = m.index;
      if (REGEX.test(body)) {
        lexer.lastIndex = REGEX.lastIndex;
        seen.calls += calls(body.slice(m.index, lexer.lastIndex));
      }
    }
    end = lexer.lastIndex;
    t.push(s);
  }
  const vars = new Map(), paths = new Set(), allowed = new Set();
  function resolve(a) {
    if (!a?.length) return null;
    if (a[1] === '=') a = a.slice(2);
    if (a[0] === '(' && a.at(-1) === ')') a = a.slice(1, -1);
    if (a[0] === 'Path' && a[1] === '(' && a[3] === ')') {
      let p = literal(a[2]);
      if (a.length === 4) return p === null ? vars.get(a[2]) : [p];
      for (let i = 4; i < a.length; i += 2) {
        const q = literal(a[i + 1]);
        if (p === null || a[i] !== '/' || q === null) return null;
        p = absolute(q) ? q : `${p}/${q}`;
      }
      return [p];
    }
    if (a.length !== 1) return null;
    const value = literal(a[0]);
    return value !== null ? [value] : vars.get(a[0]);
  }
  // A name can be reused after its previous destination was checked and allowed.
  const assign = (name, values) => vars.set(name, !vars.has(name) || allowed.has(vars.get(name)) ? values : null);
  let warn = false, checks = 0, parens = 0;
  for (let i = 0; i < t.length; i++) {
    const name = t[i];
    if (name === '(') parens++;
    if (name === ')') parens = Math.max(0, parens - 1);
    // Python keyword arguments are not assignments to local variables.
    if (!parens && t[i + 1] === '=' && /^[$\w]+$/.test(name)) {
      // In tuple unpacking, earlier names are not single assignments either.
      for (let k = i - 2; k >= 0 && t[k + 1] === ',' && /^\w+$/.test(t[k]); k -= 2) vars.set(t[k], null);
      let j = i + 2;
      if (t[j] === 'Path') paths.add(name);
      while (j < t.length && j < i + 64 && !breaks.has(j) && !/^[;,]$/.test(t[j])) j++;
      assign(name, j < i + 64 ? resolve(t.slice(i + 2, j)) : null);
    }
    if (t[i + 2] === '=' && /^[+*/%-]$/.test(t[i + 1])) vars.set(name, null);
    if (name === 'for' && t[i + 2] === 'in') {
      const values = ['[', '('].includes(t[i + 3]) ? argsOf(t, i + 3).map(a => resolve(a)?.[0]) : [];
      assign(t[i + 1], values.length && values.every(Boolean) ? values : null);
    }
    if (t[i + 1] !== '(') continue;
    const obj = t[i - 1] === '.' ? t[i - 2] : '';
    if (name === 'chdir') dir = null;
    let target;
    if (name === 'open' || name === 'write_text' || name === 'write_bytes') {
      const args = argsOf(t, i + 1);
      if (name === 'open' && op === 'perl') {
        if (!/^[>+]/.test(resolve(args[1])?.[0])) continue;
        target = args[2];
      } else {
        const direct = !obj || ['io', 'builtins', 'codecs', 'File'].includes(obj);
        const receiver = obj === ')' ? t.slice(Math.max(0, i - 64), i - 1) : [obj];
        const start = receiver.lastIndexOf('Path');
        if (name === 'open') {
          if (!direct && !paths.has(obj) && start < 0) continue;
          const mode = args.find(a => a[0] === 'mode' && a[1] === '=') || args[direct ? 1 : 0];
          if (!mode?.length || (mode[1] === '=' && mode[0] !== 'mode')) continue;
          const modes = resolve(mode);
          if (!modes) { warn = true; continue; }
          if (!modes.some(s => /[wax+]/.test(s))) continue;
        }
        if (direct) target = args.find(a => a[0] === 'file' && a[1] === '=') || args[0];
        else target = start < 0 ? receiver : receiver.slice(start && receiver[start - 1] === '(' ? start - 1 : start);
      }
    } else if ((obj === 'shutil' && /^(?:copy|copy2|copyfile|copytree|move)$/.test(name)) ||
               (obj === 'os' && /^(?:rename|replace)$/.test(name)) || (op === 'node' && /^(?:copyFile|rename)(?:Sync)?$/.test(name))) {
      target = argsOf(t, i + 1)[1];
    } else if ((op === 'node' && /^(?:(?:writeFile|appendFile)(?:Sync)?|createWriteStream)$/.test(name)) || (obj === 'File' && name === 'write')) {
      target = argsOf(t, i + 1)[0];
    } else continue;
    if (name === 'open' ? op !== 'perl' : name !== 'rename' || obj === 'os') seen.calls++;
    const resolved = resolve(target);
    if (!resolved) warn = true;
    else for (const p of resolved) {
      if (++checks > 128 || p.length > 4096) return 'warn';
      if (!p || (!absolute(p) && !dir)) warn = true;
      else if (!accept(absolute(p) ? p : `${dir}/${p}`)) return 'deny';
    }
    if (!warn) allowed.add(resolved);
  }
  return warn ? 'warn' : null;
}
module.exports = { inspect };
