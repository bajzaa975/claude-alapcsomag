'use strict';
// Shell-command scanning helpers shared by kill-guard and find-root-guard (pattern scanning, not a
// shell parser): the command word of a segment, `$(...)`/backtick bodies, `bash -c` style inner text.
const rules = require('./secret-rules');

// Shell keywords that may precede a command word (`then pkill`, `do killall`, `! pkill`).
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
const PREFIXES = new Set(['sudo', 'command', 'env', 'time', 'nohup', 'exec', 'nice', 'timeout', 'xargs']);
// Per prefix: the flags that take a separate value (sudo -n/-k/-s take none).
const VALUE_FLAGS = {
  sudo: new Set(['-u', '-g', '-C', '-U', '-p', '-D', '-r', '-t', '-T']),
  env: new Set(['-u', '-C']),
  nice: new Set(['-n']),
  timeout: new Set(['-s', '-k']),
  xargs: new Set(['-n', '-P', '-I', '-L', '-s', '-d', '-E', '-a']),
};
// `<<DELIM` line kept (group 1), its body (group 4) through the closing DELIM line dropped.
const HEREDOC = /(<<-?[ \t]*(['"]?)(\w+)\2[^\n]*)\n([\s\S]*?)\n[ \t]*\3[ \t]*(?=\n|$)/g;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const DURATION = /^\d+(?:\.\d+)?[smhd]?$/i;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'powershell', 'pwsh', 'cmd']);
function name(w) {
  return rules.baseName(w).toLowerCase().replace(/\.exe$/, '');
}

// `-Name`, `-N`, `-name:x` etc.: the word abbreviates `full` with at least `min` letters.
function param(w, full, min) {
  const m = /^-([a-z]+)(?::.*)?$/i.exec(w);
  return !!m && m[1].length >= min && full.startsWith(m[1].toLowerCase());
}

// The bodies of `$(...)` and backtick substitutions outside single quotes: the splitter keeps a
// double-quoted one inside one word, so its commands would never head a segment. `ps`: a
// backslash is literal (PowerShell, cmd); only a backtick right after one is read as an escape.
function substitutions(cmd, ps) {
  const out = [];
  let sq = false;
  let dq = false;
  // A quoted-delimiter heredoc body is literal text: its `$(` and backticks never run.
  cmd = cmd.replace(HEREDOC, (m, line, q) => (q ? line : m));
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (ch === '\\' && !sq && !ps) i++;   // an escaped `, $ or quote is literal
    else if (ch === "'" && !dq) sq = !sq;
    else if (ch === '"' && !sq) dq = !dq;
    else if (sq) continue;
    else if (ps && ch === '`' && cmd[i - 1] === '\\') i++;
    else if (ch === '$' && cmd[i + 1] === '(') {
      let depth = 0;
      let j = i + 1;
      for (; j < cmd.length; j++) {
        if (cmd[j] === '(') depth++;
        else if (cmd[j] === ')' && --depth === 0) break;
      }
      // A heredoc body is data (a commit message), not commands. Nested ones are found as the scan goes on.
      out.push(cmd.slice(i + 2, j).replace(HEREDOC, '$1'));
    } else if (ch === '`') {
      const j = cmd.indexOf('`', i + 1);
      out.push(cmd.slice(i + 1, j < 0 ? cmd.length : j));
      if (j < 0) break;
      i = j;
    }
  }
  return out;
}

// The command a segment runs, past sudo/env/nice/nohup/timeout/xargs (+ their flags), VAR=1,
// PowerShell `$x =`, rtk proxy|err|test.
function head(words) {
  let i = 0;
  let xargs = false;
  while (i < words.length) {
    const w = words[i];
    const n = name(w);
    if (ASSIGNMENT.test(w) || KEYWORDS.has(n)) { i++; continue; }
    if (w.startsWith('$') && words[i + 1] === '=') { i += 2; continue; }
    if (n === 'rtk') { i++; if (/^(proxy|err|test)$/i.test(words[i] || '')) i++; continue; }
    if (!PREFIXES.has(n)) break;
    if (n === 'command' && /^-[a-z]*v/i.test(words[i + 1] || '')) return null;   // command -v: a lookup
    if (n === 'xargs') xargs = true;
    i++;
    const vf = VALUE_FLAGS[n];
    while (i < words.length && (words[i].startsWith('-') || ASSIGNMENT.test(words[i]) ||
      (n === 'xargs' && /^\d+$/.test(words[i])))) {
      i += vf && vf.has(words[i]) ? 2 : 1;
    }
    if (n === 'timeout' && DURATION.test(words[i] || '')) i++;
  }
  return i < words.length ? { name: name(words[i]), word: words[i], args: words.slice(i + 1), xargs } : null;
}

function nestedInner(c) {
  if (!SHELLS.has(c.name)) return null;
  const k = c.args.findIndex(a => (c.name === 'cmd' ? /^(\/\/?|-)[ck]$/i.test(a)
    : c.name === 'powershell' || c.name === 'pwsh' ? param(a, 'command', 1) : /^-[a-z]*c[a-z]*$/i.test(a)));
  return k >= 0 && k < c.args.length - 1 ? c.args.slice(k + 1).join(' ') : null;
}

module.exports = { name, param, substitutions, head, nestedInner, HEREDOC };
