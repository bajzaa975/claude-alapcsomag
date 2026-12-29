'use strict';
// Shell words, not substrings: quoted arguments are data unless an interpreter consumes them.
// This is a bounded literal recognizer, not a shell or language evaluator.
const PROGRAM = /^(?:python(?:3(?:\.\d+)?)?|py|node|perl|ruby)$/i;
const base = s => (s || '').split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i, '').toLowerCase();
function executable(words) {
  let i = 0;
  while (i < words.length) {
    const w = base(words[i]);
    if (/^\w+=/.test(words[i]) || /^(?:nohup|exec|command|sudo|time|if|then|do|!)$/.test(w)) { i++; continue; }
    if (w !== 'env' && w !== 'timeout') break;
    i++;
    while (words[i]?.startsWith('-')) i += /^(?:-k|-s|-u|--kill-after|--signal|--unset)$/.test(words[i]) ? 2 : 1;
    if (w === 'timeout') i++;
  }
  return words.slice(i);
}

// Consume a body once, including a final stdin body ending at EOF for a plain
// interpreter/cat header. A comment or quoted example must not hide a later command.
function headers(cmd, bodies, terminatedOnly = false) {
  if (!cmd.includes('<<')) return cmd;
  const lines = cmd.split('\n'), out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /(?<!<)<<-?(?!<)[ \t]*(['"]?)([A-Za-z_]\w{0,127})\1(?!\w)/.exec(line);
    if (!m) { out.push(line); continue; }
    let end = i + 1;
    while (end < lines.length && lines[end].trim() !== m[2]) end++;
    if (end === lines.length && (terminatedOnly || !/(?:^|[;&|])\s*(?:cat|python3?|py|node|ruby|perl|ssh)\s+[^#'";]*$/.test(line.slice(0, m.index)))) {
      return out.concat(lines.slice(i)).join('\n');
    }
    out.push(bodies ? line + ' \0' + bodies.push(lines.slice(i + 1, end).join('\n')) : line);
    i = end;
  }
  return out.join('\n');
}

// Track plain shell assignments and cd for literal relative paths only. Never run shell code.
function location(cwd) {
  const vars = new Map();
  let dir = cwd, previous = cwd;
  const expand = p => p.replace(/^\$(?:\{(\w+)\}|(\w+))(?=\/|$)/, (s, a, b) => (a || b) === 'PWD' ? dir : vars.get(a || b) || s);
  const resolve = p => {
    const q = expand(p);
    return /^(?:[~/$\\]|[a-z]:)/i.test(q) || !dir ? q : `${dir}/${q}`;
  };
  function update(segment) {
    const m = /^(cd\s+|[A-Za-z_]\w*=)([\w/.$~{}-]+)$/.exec(segment.trim());
    if (!m) {
      if (/^cd\s+-\s+>/.test(segment.trim())) [previous, dir] = [dir, previous];
      return;
    }
    const p = expand(m[2]);
    if (p.length > 4096) return;
    if (m[1].startsWith('cd') && !m[1].endsWith('=')) [previous, dir] = [dir, p === '-' ? previous : resolve(p)];
    else vars.set(m[1].slice(0, -1), p);
  }
  return { update, resolve };
}

function inspect(cmd, cwd, accept, depth = 0) {
  const bodies = [];
  const text = headers(cmd, bodies);
  const loc = location(cwd);
  let words = [], stdin = '', warn = false;
  // Match a word in pieces so that e.g. --eval="..." stays one argument.
  const tokens = /[ \t\r]+|[;\n|&()]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|[^ \t\r\n;|&()"']+|["']/g;
  let gap = true, comment = false;
  for (const [part] of (text + '\n').matchAll(tokens)) {
    if (part === '\n') comment = false;
    if (comment || (gap && part.startsWith('#'))) { comment = true; continue; }
    if (/^[ \t\r]/.test(part)) { gap = true; continue; }
    if (!/^[;\n|&()]$/.test(part)) {
      const val = part.startsWith('"') ? part.slice(1, -1).replace(/\\(["\\$`])/g, '$1') : part.startsWith("'") ? part.slice(1, -1) : part;
      if (gap) words.push(val); else words[words.length - 1] += val;
      gap = false;
      continue;
    }
    if (words.length <= 2 || words[0] === 'cd') loc.update(words.join(' '));
    const [exe, ...args] = executable(words);
    const op = base(exe?.split('<<', 1)[0]);
    if (op === 'claude' && !/^(?:plugin|mcp)$/.test(args[0]) && args.some(a => /^(?:-p|--print)(?:=|$)/.test(a))) {
      // The sole night-run recovery form (skills/night-run/render/allowlist.md).
      if (!/^claude[ \t]+-p[ \t]+--resume[ \t]+[A-Za-z0-9_-]{1,128}$/.test(cmd.trim())) return 'r2-claude-p';
    } else if (depth < 4 && /^(?:ba|da|z|k)?sh$/.test(op)) {
      const i = args.findIndex(a => /^-[a-z]*c[a-z]*$/i.test(a));
      if (i >= 0 && args[i + 1]) {
        const hit = inspect(args[i + 1], cwd, accept, depth + 1);
        if (hit && hit !== 'warn') return hit;
        warn ||= !!hit;
      }
    } else if (PROGRAM.test(op)) {
      let body = stdin;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a.startsWith('\0')) body = bodies[Number(a.slice(1)) - 1];
        if (a === '<<<' || /^(?:-c|-e|-E|--eval)$/.test(a)) { body = args[i + 1]; break; }
        if (a.startsWith('<<<')) { body = a.slice(3); break; }
        if (a.startsWith('--eval=')) { body = a.slice(7); break; }
        if (/^-[ce]./.test(a)) { body = a.slice(2); break; }
      }
      if (body) {
        const result = writes(body, op, p => accept(loc.resolve(p)));
        if (result === 'deny') return 'r2-inline';
        warn ||= result === 'warn';
      }
    }
    stdin = part === '|' && /^(?:echo|printf|cat)$/.test(op) ? args.map(a => a.startsWith('\0') ? bodies[Number(a.slice(1)) - 1] : a).join(' ') : '';
    words = []; gap = true;
  }
  return warn ? 'warn' : null;
}

// Tokenize strings and comments before matching calls. A compound expression is unknown,
// never a guessed filename. Keep scans of nested arguments local and cap filesystem probes.
const TOKEN = /#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*"|`(?:[^`\\]|\\[\s\S])*`|[$\w]+|==|[^\s]/g;
const literal = s => /^['"`]/.test(s) && !s.includes('${') && !s.includes('#{') ? s.slice(1, -1).replace(/\\(['"\\])/g, '$1') : null;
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
function writes(body, op, accept) {
  const t = [];
  for (const [s] of body.matchAll(TOKEN)) {
    if (!/^(?:#|\/\/|\/\*)/.test(s)) t.push(s);
    if (t.length > 100000) break;
  }
  const vars = new Map();
  function resolve(a) {
    if (!a?.length) return null;
    if (a[1] === '=') a = a.slice(2);
    if (a.length === 4 && a[0] === 'Path' && a[1] === '(' && a[3] === ')') a = [a[2]];
    if (a.length !== 1) return null;
    const value = literal(a[0]);
    return value !== null ? [value] : vars.get(a[0]);
  }
  let warn = false, checks = 0;
  for (let i = 0; i < t.length; i++) {
    const name = t[i];
    if (t[i + 1] === '=' && /^[$\w]+$/.test(name)) {
      const end = t[i + 2] === 'Path' ? i + 6 : i + 3;
      vars.set(name, /^[+./%]$/.test(t[end]) || (t[i + 2] === 'f' && /^['"]/.test(t[i + 3])) ? null : resolve(t.slice(i + 2, end)));
    }
    if (name === 'for' && t[i + 2] === 'in' && ['[', '('].includes(t[i + 3])) {
      const values = argsOf(t, i + 3).map(a => resolve(a)?.[0]);
      vars.set(t[i + 1], values.length && values.every(Boolean) ? values : null);
    }
    if (t[i + 1] !== '(') continue;
    const obj = t[i - 1] === '.' ? t[i - 2] : '';
    let target;
    if (name === 'open' || name === 'write_text' || name === 'write_bytes') {
      const [a, b, c] = argsOf(t, i + 1);
      if (name === 'open' && op === 'perl') {
        if (!/^[>+]/.test(resolve(b)?.[0])) continue;
        target = c;
      } else {
        if (name === 'open' && !/[wax+]/.test(resolve((obj && !['io', 'builtins'].includes(obj)) ? a : b)?.[0] || '')) continue;
        target = !obj || ['io', 'builtins'].includes(obj) ? a : obj !== ')' ? [obj] : t[i - 5] === 'Path' ? t.slice(i - 5, i - 1) : null;
      }
    } else if ((obj === 'shutil' && /^(?:copy|copy2|copyfile|copytree|move)$/.test(name)) ||
               (obj === 'os' && /^(?:rename|replace)$/.test(name)) || (op === 'node' && /^(?:copyFile|rename)(?:Sync)?$/.test(name))) {
      target = argsOf(t, i + 1)[1];
    } else if ((op === 'node' && /^(?:(?:writeFile|appendFile)(?:Sync)?|createWriteStream)$/.test(name)) || (obj === 'File' && name === 'write')) {
      target = argsOf(t, i + 1)[0];
    } else continue;
    const paths = resolve(target);
    if (!paths) warn = true;
    else for (const p of paths) {
      if (++checks > 128 || p.length > 4096) return 'warn';
      if (/\$[\w{]/.test(p)) warn = true;
      else if (!accept(p)) return 'deny';
    }
  }
  return warn ? 'warn' : null;
}
module.exports = { inspect, headers, location };
