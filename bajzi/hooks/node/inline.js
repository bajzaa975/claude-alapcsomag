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

// Only a bare interpreter or '-' takes its program from stdin. A script's input is data.
function source(args, stdin) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '<<<' || /^(?:-c|-e|-E|--eval)$/.test(a)) return args[i + 1];
    if (a.startsWith('<<<')) return a.slice(3);
    if (a.startsWith('--eval=')) return a.slice(7);
    if (/^-[ce]./.test(a)) return a.slice(2);
    if (/^\d*[<>]/.test(a)) { if (/^\d*[<>]+$/.test(a)) i++; continue; }
    if (a === '-') return stdin;
    if (!a.startsWith('-')) return null;
  }
  return stdin;
}

const absolute = p => /^(?:\/|[a-z]:[\\/])/i.test(p);
function inspect(cmd, cwd, accept, depth = 0) {
  const bodies = [], parents = [];
  const text = headers(cmd, bodies);
  let words = [], stdin = '', warn = false, dir = cwd;
  // Match a word in pieces so that e.g. --eval="..." stays one argument.
  const tokens = /[ \t\r]+|&&|\|\||[;\n|&()]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|`[^`]*`|[^ \t\r\n;|&()"'`]+|["'`]/g;
  let gap = true, comment = false;
  for (const [part] of (text + '\n').matchAll(tokens)) {
    if (part === '\n') comment = false;
    if (comment || (gap && part.startsWith('#'))) { comment = true; continue; }
    if (/^[ \t\r]/.test(part)) { gap = true; continue; }
    if (!/^(?:[;\n|&()]|&&|\|\|)$/.test(part)) {
      if (depth < 4 && (part.startsWith('"') || part.startsWith('`'))) {
        for (const m of part.matchAll(/(?<!\\)(?:\$\(([^()]*)\)|`([^`]*)`)/g)) {
          const hit = inspect(m[1] ?? m[2], dir, accept, depth + 1);
          if (hit && hit !== 'warn') return hit;
          warn ||= !!hit;
        }
      }
      const val = part.startsWith('"') ? part.slice(1, -1).replace(/\\(["\\$`])/g, '$1') : part.startsWith("'") ? part.slice(1, -1) : part;
      if (gap) words.push(val); else words[words.length - 1] += val;
      gap = false;
      continue;
    }
    const marker = words.find(a => a.startsWith('\0'));
    if (marker) stdin = bodies[Number(marker.slice(1)) - 1];
    const [exe, ...args] = executable(words.filter(a => !a.startsWith('\0')));
    const op = base(exe);
    if (part === '(') parents.push(dir);
    if (part === ')') dir = parents.pop() ?? null;
    if (op === 'cd') {
      const p = args[0];
      // Do not infer the result of expansions, a background job or conditional flow.
      dir = words.length === 2 && /^[\w./-]+$/.test(p) && p !== '-' && !/^(?:&|\||\|\||\()$/.test(part)
        ? absolute(p) ? p : dir && `${dir}/${p}` : null;
      if (dir?.length > 4096) dir = null;
    } else if (op === 'pushd' || op === 'popd') dir = null;
    if (op === 'claude' && !/^(?:plugin|mcp)$/.test(args[0]) && args.some(a => /^(?:-p|--print)(?:=|$)/.test(a))) {
      // The sole night-run recovery form (skills/night-run/render/allowlist.md).
      if (!/^claude[ \t]+-p[ \t]+--resume[ \t]+[A-Za-z0-9_-]{1,128}$/.test(cmd.trim())) return 'r2-claude-p';
    } else if (depth < 4 && /^(?:ba|da|z|k)?sh$/.test(op)) {
      const i = args.findIndex(a => /^-[a-z]*c[a-z]*$/i.test(a));
      if (i >= 0 && args[i + 1]) {
        const hit = inspect(args[i + 1], dir, accept, depth + 1);
        if (hit && hit !== 'warn') return hit;
        warn ||= !!hit;
      }
    } else if (PROGRAM.test(op)) {
      const body = source(args, stdin);
      if (body) {
        const result = writes(body, op, dir, accept);
        if (result === 'deny') return 'r2-inline';
        warn ||= result === 'warn';
      }
    }
    stdin = part === '|' && /^(?:echo|printf|cat)$/.test(op) ? marker ? stdin : args.join(' ') : '';
    words = []; gap = true;
  }
  return warn ? 'warn' : null;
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
function writes(body, op, dir, accept) {
  const t = [], breaks = new Set(), lexer = op === 'node' ? JS : SCRIPT;
  lexer.lastIndex = 0;
  let m, end = 0;
  while ((m = lexer.exec(body))) {
    const s = m[0];
    if (op === 'node' ? /^(?:\/\/|\/\*)/.test(s) : s.startsWith('#')) continue;
    if (body.slice(end, m.index).includes('\n')) breaks.add(t.length);
    if (s === '/' && op === 'node' && (!t.length || /^(?:[=(,:;!\[{]|return)$/.test(t.at(-1)))) {
      REGEX.lastIndex = m.index;
      if (REGEX.test(body)) lexer.lastIndex = REGEX.lastIndex;
    }
    end = lexer.lastIndex;
    t.push(s);
  }
  const vars = new Map(), paths = new Set();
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
  // Work back only through the receiver's parentheses. A computed Path is
  // still a known receiver, but its destination will resolve to unknown.
  function pathReceiver(last) {
    let depth = 0;
    for (let j = last; j >= 0 && last - j < 64; j--) {
      if (t[j] === ')') depth++;
      if (t[j] !== '(' || --depth) continue;
      if (t[j - 1] === 'Path') return t.slice(j - 1, last + 1);
      if (t[j + 1] === 'Path') return t.slice(j, last + 1);
      break;
    }
  }
  function assign(name, values) {
    vars.set(name, vars.has(name) ? null : values);
  }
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
        const receiver = obj === ')' ? pathReceiver(i - 2) : [obj];
        if (name === 'open') {
          if (!direct && !paths.has(obj) && !(obj === ')' && receiver)) continue;
          const mode = args.find(a => a[0] === 'mode' && a[1] === '=') || args[direct ? 1 : 0];
          if (!mode?.length || (mode[1] === '=' && mode[0] !== 'mode')) continue;
          const modes = resolve(mode);
          if (!modes) { warn = true; continue; }
          if (!modes.some(s => /[wax+]/.test(s))) continue;
        }
        if (direct) target = args.find(a => a[0] === 'file' && a[1] === '=') || args[0];
        else target = receiver;
      }
    } else if ((obj === 'shutil' && /^(?:copy|copy2|copyfile|copytree|move)$/.test(name)) ||
               (obj === 'os' && /^(?:rename|replace)$/.test(name)) || (op === 'node' && /^(?:copyFile|rename)(?:Sync)?$/.test(name))) {
      target = argsOf(t, i + 1)[1];
    } else if ((op === 'node' && /^(?:(?:writeFile|appendFile)(?:Sync)?|createWriteStream)$/.test(name)) || (obj === 'File' && name === 'write')) {
      target = argsOf(t, i + 1)[0];
    } else continue;
    const resolved = resolve(target);
    if (!resolved) warn = true;
    else for (const p of resolved) {
      if (++checks > 128 || p.length > 4096) return 'warn';
      if (!p || (!absolute(p) && !dir)) warn = true;
      else if (!accept(absolute(p) ? p : `${dir}/${p}`)) return 'deny';
    }
  }
  return warn ? 'warn' : null;
}
module.exports = { inspect };
