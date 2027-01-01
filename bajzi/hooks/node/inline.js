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
    const body = lines.slice(i + 1, end).join('\n');
    const id = bodies.push({ body, quoted: !!m[1], expands: !m[1] && /\$\(|`/.test(body) });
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
  let count = text.match(writes)?.length || 0;
  for (const m of text.matchAll(/((?<!\b(?:io|codecs|gzip|Image|File|builtins))\.)?\bopen\s*\(/g)) {
    // Undo shell quote layers for the net only. Stop at this call's closing parenthesis.
    const start = m.index + m[0].length - 1;
    const args = argsOf(text.slice(start, start + 4096).replace(/'\\''/g, "'").replace(/\\+/g, '').match(new RegExp(SCRIPT)), 0);
    const mode = args.find(a => a[0] === 'mode' && a[1] === '=')?.[2] || args[m[1] ? 0 : 1]?.[0];
    if (/^['"][rbt]*[wax+][rwaxbt+]*['"]$/.test(mode)) count++;
  }
  return count;
}
function inspect(cmd, cwd, accept, depth = 0, visit) {
  const bodies = [], seen = { calls: 0 };
  const text = headers(cmd, bodies);
  let words = [], dir = cwd, piped = false, warn = false, substitution = false, pending = false;
  let compound = 0, linked, pipeData = '', gap = true, comment = false;
  let examples = !bodies.some(b => b.expands) && !/^[ \t]*(?:claude|python3?|py|node|perl|ruby|php)\b|\\'/im.test(text);
  const tokens = /[ \t\r]+|\d*>&\d+|&&|\|\||[;\n|&()]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|`[^`]*`|[^ \t\r\n;|&()"'`]+|["'`]/g;
  for (const [part] of (text + '\n').matchAll(tokens)) {
    if (part === '\n') comment = false;
    if (comment || (gap && part.startsWith('#'))) { comment = true; continue; }
    if (/^[ \t\r]/.test(part)) { gap = true; continue; }
    if (!/^(?:[;\n|&()]|&&|\|\|)$/.test(part)) {
      if (part[0] !== "'" && /\$\(|`/.test(part)) {
        substitution = true;
        if (depth < 4) for (const m of part.matchAll(/(?<!\\)(?:\$\(([^()]*)\)|`([^`]*)`)/g)) {
          const hit = inspect(m[1] ?? m[2], null, accept, depth + 1, visit);
          if (hit) return visit ? hit : 'r2-claude-p';
        }
      }
      const val = part.startsWith('"') ? part.slice(1, -1).replace(/\\(["\\$`])/g, '$1') : part.startsWith("'") ? part.slice(1, -1) : part;
      // Only the launch scan treats an unquoted PowerShell assignment RHS as a command.
      if (visit && words.length <= 2 && !/^["']/.test(part) && (words[0] || part).startsWith('$')) {
        const rhs = /^\$\w+\s*=\s*(\S+)$/.exec([...words, part].join(' '));
        if (rhs) { words = [rhs[1]]; gap = false; continue; }
      }
      if (gap) words.push(val); else words[words.length - 1] += val;
      gap = false;
      continue;
    }
    const marker = words.find(a => a.startsWith('\0'));
    const [exe, ...args] = executable(words.filter(a => !a.startsWith('\0')));
    const op = base(exe), doc = marker && bodies[Number(marker.slice(1)) - 1], stdin = doc?.body;
    if (/^(?:[&()]|\|\|)$/.test(part) || words.includes('{') || /^(pushd|popd)$/.test(op)) dir = null;
    if (visit) {
      const hit = visit(op, args, words.slice(0, words.indexOf(exe)));
      if (hit) return hit;
    }
    if (!visit && op === 'cd') {
      const p = args[0];
      seen.uncertainCd = compound > 0 || !!linked || (!absolute(p) && seen.uncertainCd);
      dir = dir && words.length === 2 && /^[\w./-]+$/.test(p) && p !== '-' && part !== '|' && !piped
        ? absolute(p) ? p : `${dir}/${p}` : null;
      if (dir?.length > 4096) dir = null;
    } else if (!visit && op === 'claude' && !/^(?:plugin|mcp)$/.test(args[0]) && args.some(a => /^(?:-p|--print)(?:=|$)/.test(a))) {
      // The sole night-run recovery form (skills/night-run/render/allowlist.md).
      return /^claude[ \t]+-p[ \t]+--resume[ \t]+[A-Za-z0-9_-]{1,128}$/.test(cmd.trim()) ? null : 'r2-claude-p';
    } else if (visit && depth < 4 && /^(eval|cmd|powershell|pwsh)$/.test(op)) {
      const flag = op === 'cmd' ? /^\/c$/i : /^-(?:c|command)$/i;
      const i = op === 'eval' ? 0 : args.findIndex(a => flag.test(a)) + 1;
      if (op === 'eval' || (i && !args.slice(0, i - 1).some(a => /^-file$/i.test(a)))) {
        const hit = inspect(args.slice(i).join(' '), null, accept, depth + 1, visit);
        if (hit) return hit;
      }
    } else if (depth < 4 && /^(?:ba|da|z|k)?sh$/.test(op)) {
      const i = args.findIndex(a => /^-[a-z]*c[a-z]*$/i.test(a));
      if (i >= 0 && args[i + 1]) {
        const hit = inspect(args[i + 1], null, accept, depth + 1, visit);
        if (hit) return visit ? hit : 'r2-claude-p';
      }
    } else if (!visit && op === 'cat' && stdin && !doc.expands && part !== '|') seen.calls += calls(stdin);
    else if (!visit && PROGRAM.test(op)) {
      const body = source(args, stdin);
      if (!body && /\.(?:py|js|rb|pl)$/.test(args[0])) seen.calls += calls(stdin || pipeData);
      if (body && dir && !piped && !substitution && exe === words[0]) {
        const result = writes(body, op, dir, accept, seen);
        pending ||= result === 'deny';
        warn ||= result === 'warn';
      }
    }
    if (pending && part !== '&&' && part !== '|') return part === '&' || part === '||' ? { warn: 'r2-inline' } : 'r2-inline';
    if (/^(?:if|while|until|for|case)$/.test(words[0])) compound++;
    if (/^(?:fi|done|esac)$/.test(words[0]) && compound) compound--;
    if (linked === 'cd' && words.length && !PROGRAM.test(op)) seen.uncertainCd = true;
    if (words.length) linked = part === '&&' && (op || true);
    pipeData = part === '|' && !substitution && /^(?:echo|printf)$/.test(op) ? args.join(' ') : '';
    if (words.length) examples &&= exe === words[0] && (/^(?:grep|rg|cat|head|tail|wc|sort|uniq|cut|cd|echo|printf|true|ls)$/.test(op) ||
      (op === 'git' && /^(?:add|commit|log|status|diff|grep|show)$/.test(args[0])) || (/^(?:gpt|glm)$/.test(op) && args.includes('-p')));
    piped = part === '|'; substitution = false; words = []; gap = true;
  }
  if (visit) return null;
  const raw = examples && text.replace(/\$\(cat\s+\0(\d+)\s*\)/g, (s, id) => bodies[id - 1]?.quoted ? '' : s);
  if (depth || (examples && !/\$\(|`/.test(raw.replace(tokens, s => s[0] === "'" ? '' : s)))) return null;
  if (warn || seen.unverified) return { warn: 'r2-inline' };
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
  let m, end = 0, stringCalls = 0;
  while ((m = lexer.exec(body))) {
    const s = m[0];
    if (/^['"`]/.test(s) && s.lastIndexOf(')') > s.lastIndexOf('(')) stringCalls += calls(s);
    if (op === 'node' ? /^(?:\/\/|\/\*)/.test(s) : s.startsWith('#')) { seen.calls += calls(s); continue; }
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
  if (op !== 'node' || !t.includes('/')) seen.calls += stringCalls;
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
      else if (seen.uncertainCd && !absolute(p)) seen.unverified = true;
    }
    if (!warn) allowed.add(resolved);
  }
  return warn ? 'warn' : null;
}
module.exports = { inspect, findCommand: (cmd, visit) => inspect(cmd, null, null, 0, visit) };
