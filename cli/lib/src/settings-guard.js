"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.splitCommands = exports.SETTINGS_DENY = exports.PAIR_DENY = exports.OWNER_REQUESTS = exports.GUARD_TAG = exports.ITEMS_FILES = exports.PLUGIN_KEY = void 0;
exports.pluginsDataDir = pluginsDataDir;
exports.orcaDataDir = orcaDataDir;
exports.touchesSettingsStore = touchesSettingsStore;
exports.installedGuardDirs = installedGuardDirs;
exports.guardPaths = guardPaths;
exports.canonical = canonical;
exports.parseShell = parseShell;
exports.extractSubstitutions = extractSubstitutions;
exports.guardUpdateCommand = guardUpdateCommand;
exports.shellDenial = shellDenial;
exports.settingsWriteDenial = settingsWriteDenial;
exports.settingsLineDenial = settingsLineDenial;
// Keeps agents out of the files that decide what agents may do (docs/GUARD.md):
//
// - the plugin's own settings store, where each project's merge rule and push policy live
//   (src/project.ts): `<Orca user data>/plugins-data/[<source>.]loomwright-orca/`;
// - Claude Code settings: `~/.claude/settings.json`, `~/.claude/settings.local.json`, any project's
//   `.claude/settings*.json`, and the managed-settings folder;
// - Orca's settings: `<Orca user data>/profiles/` (the `settings` document of `profile-state.db`,
//   and the older `orca-data.json`), `orca-profile-index.json`, the plugin kill list and lock file,
//   and Orca's agent-hook scripts (`~/.orca/agent-hooks/`, `<Orca user data>/agent-hooks/`),
//   which carry the plugin's agent.tool.before hook to Orca;
// - the installed claim guard: `<checkout>/hooks/claim-guard/` of every checkout a
//   `# loomwright-claim-guard` entry runs, and git commands that rewrite that checkout. The one
//   sanctioned change there is exactly `bash <checkout>/hooks/claim-guard/update.sh`
//   (`guardUpdateCommand`), which moves it only to a CI-green fast-forward of origin/main.
//
// Reads stay allowed (`cat`, `jq`, `grep`, `ls`, `sqlite3 -readonly`, `cp <protected> <elsewhere>`).
// Writes are refused for the file tools (Write, Edit, MultiEdit, NotebookEdit, patches) and for
// shell lines: `>`/`>>` redirects, tee, `sed -i`, cp/mv/rm/ln/chmod… onto those paths, `jq … > f`,
// and interpreters (python, node, perl, bash -c, …) whose code names one of them.
//
// Pure and synchronous, like src/guard.ts: Orca's agent.tool.before / terminal.send hooks and the
// Claude Code PreToolUse hook (hooks/claim-guard) both call it. It reads only the tool call, so it
// is an accident guard, not a sandbox: a script that computes a path (`bash x.sh`, `Path.home() /
// x`) is not seen. Limits: docs/GUARD.md.
const guard_1 = require("./guard");
Object.defineProperty(exports, "splitCommands", { enumerable: true, get: function () { return guard_1.splitCommands; } });
exports.PLUGIN_KEY = 'loomwright-orca';
/** Orca's `plugins-data` folder, per platform (docs/PROJECTS.md). */
function pluginsDataDir(platform, home, appData) {
    if (platform === 'darwin')
        return `${home}/Library/Application Support/orca/plugins-data`;
    if (platform === 'win32')
        return `${appData ?? `${home}\\AppData\\Roaming`}\\orca\\plugins-data`;
    return `${home}/.config/orca/plugins-data`;
}
/** Orca's user-data folder (the parent of `plugins-data`). */
function orcaDataDir(platform, home, appData) {
    return pluginsDataDir(platform, home, appData).replace(/[\\/]plugins-data$/, '');
}
// Which `[<source>.]loomwright-orca` folder is the live store is src/store-path.ts's question; this
// guard protects every one of them.
/** Orca names the folder by the plugin's key: the manifest id, prefixed by where it came from
 *  (`local.loomwright-orca` for a folder or dev load), so any `<source>.` prefix matches too. */
const STORE_RE = new RegExp(`plugins-data/+(?:[A-Za-z0-9_-]+\\.)*${exports.PLUGIN_KEY}(?![A-Za-z0-9_.-])`, 'i');
/** Any project's (and the user's) Claude Code settings file. */
const CLAUDE_SETTINGS_RE = /(?:^|\/)\.claude\/settings[^/]*\.json$/i;
/** Loosely: code that names a Claude settings file, also when it builds the path from parts
 *  (`'.claude', 'settings.json'`, `".claude" / "settings.local.json"`) or globs it (`settings*.json`). */
const CLAUDE_SETTINGS_LOOSE = /\.claude\b[^\n]{0,60}?settings[\w.*?[\]-]*\.json/i;
/** Orca file names worth naming in code even without their folder. */
const ORCA_NAMES = /profile-state\.db|orca-data\.json|orca-profile-index\.json|plugin-kill-list\.json|plugins\.lock\.json|\.?orca\/agent-hooks|bot-items\.sqlite/i;
/** Orca's items database and its SQLite side files (`<Orca data>/bot-items.sqlite*`). */
exports.ITEMS_FILES = ['bot-items.sqlite', 'bot-items.sqlite-wal', 'bot-items.sqlite-shm', 'bot-items.sqlite-journal'];
/** Shell escapes, quotes and Windows separators removed, so `Application\ Support`,
 *  `"…/plugins-data/loomwright-orca"` and `…\plugins-data\loomwright-orca` all match. */
function normalize(text) {
    return text.replace(/\\(?= )/g, '').replace(/["']/g, '').replace(/\\/g, '/');
}
function touchesSettingsStore(text) {
    return STORE_RE.test(normalize(text));
}
exports.GUARD_TAG = '# loomwright-claim-guard';
/** The `<checkout>/hooks/claim-guard` folders the `# loomwright-claim-guard` entries of a Claude
 *  settings file run (hooks/claim-guard/install.sh writes them). */
function installedGuardDirs(settingsText) {
    const out = new Set();
    for (const match of settingsText.matchAll(/'([^']*?)\/lib\/hooks\/claim-guard\/src\/main\.js'\s*#\s*loomwright-claim-guard/g)) {
        out.add(match[1].replace(/\\'/g, "'"));
    }
    return [...out];
}
/** Everything the settings guard protects on this machine. `guardDirs` are installed
 *  `<checkout>/hooks/claim-guard` folders; `storeDir` is the plugin's store folder when known. */
function guardPaths(opts) {
    const { platform, home } = opts;
    const orca = orcaDataDir(platform, home, opts.appData).replace(/\\/g, '/');
    const managed = platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : platform === 'win32' ? 'C:/Program Files/ClaudeCode' : '/etc/claude-code';
    const h = home.replace(/\\/g, '/');
    const guard = (opts.guardDirs ?? []).map((d) => d.replace(/\\/g, '/').replace(/\/+$/, ''));
    return {
        home: h,
        store: opts.storeDir ? opts.storeDir.replace(/\\/g, '/') : null,
        claude: { files: [`${h}/.claude/settings.json`, `${h}/.claude/settings.local.json`], dirs: [managed] },
        orca: {
            files: [
                `${orca}/orca-profile-index.json`,
                `${orca}/orca-profile-index.json.bak`,
                `${orca}/plugins-data/plugin-kill-list.json`,
                `${orca}/plugins/plugins.lock.json`,
                // Orca's items: an owner answer written here directly would look Orca-stamped to the
                // phone-approval check (docs/PHONE-APPROVAL.md), so agents may not write it.
                ...exports.ITEMS_FILES.map((f) => `${orca}/${f}`)
            ],
            dirs: [`${orca}/profiles`, `${orca}/agent-hooks`, `${h}/.orca/agent-hooks`]
        },
        guard,
        guardCheckouts: guard.map((d) => d.replace(/\/hooks\/claim-guard$/, ''))
    };
}
const NO_PATHS = { home: '', store: null, claude: { files: [], dirs: [] }, orca: { files: [], dirs: [] }, guard: [], guardCheckouts: [] };
/** A path as the shell would see it, lower-cased (macOS and Windows file systems ignore case):
 *  `~` and `$HOME` expanded, relative paths joined to `cwd`, `.` and `..` folded. */
function canonical(raw, cwd, home) {
    let p = raw.replace(/\\/g, '/');
    if (home)
        p = p.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, home);
    const absolute = p.startsWith('/') || /^[A-Za-z]:\//.test(p);
    if (!absolute && cwd)
        p = `${canonical(cwd, null, home)}/${p}`;
    const parts = [];
    for (const part of p.split('/')) {
        if (part === '' || part === '.')
            continue;
        if (part === '..') {
            if (parts.length && parts[parts.length - 1] !== '..')
                parts.pop();
            else if (!p.startsWith('/'))
                parts.push('..');
            continue;
        }
        parts.push(part);
    }
    const joined = parts.join('/');
    return (p.startsWith('/') ? `/${joined}` : joined).toLowerCase();
}
function inside(path, root) {
    return path === root || path.startsWith(`${root}/`);
}
const WHAT_STORE = "the Loomwright plugin's settings store (each project's merge rule and push policy)";
const WHAT_CLAUDE = 'Claude Code settings (hooks, permissions, env)';
const WHAT_ORCA = "Orca's settings";
const WHAT_GUARD = 'the installed Loomwright claim guard';
const WHAT_ITEMS = "Orca's bot items (the owner's answers, which phone approval trusts)";
/** Every protected location by what it is: folders (`dir: true`, anything inside counts) and files. */
function locations(paths) {
    const c = (p) => canonical(p, null, paths.home);
    return [
        ...(paths.store ? [{ what: WHAT_STORE, path: c(paths.store), dir: true }] : []),
        ...paths.claude.files.map((p) => ({ what: WHAT_CLAUDE, path: c(p), dir: false })),
        ...paths.claude.dirs.map((p) => ({ what: WHAT_CLAUDE, path: c(p), dir: true })),
        ...paths.orca.files.map((p) => ({ what: /\/bot-items\.sqlite[^/]*$/i.test(p) ? WHAT_ITEMS : WHAT_ORCA, path: c(p), dir: false })),
        ...paths.orca.dirs.map((p) => ({ what: WHAT_ORCA, path: c(p), dir: true })),
        ...paths.guard.map((p) => ({ what: WHAT_GUARD, path: c(p), dir: true }))
    ];
}
/** The protected thing `c` (canonical) is, or is inside. */
function protectedHit(c, paths) {
    if (STORE_RE.test(c))
        return { what: WHAT_STORE, path: c };
    if (CLAUDE_SETTINGS_RE.test(c))
        return { what: WHAT_CLAUDE, path: c };
    for (const l of locations(paths))
        if (l.dir ? inside(c, l.path) : c === l.path)
            return { what: l.what, path: c };
    return null;
}
/** `c` is protected, or a folder holding something protected (`rm -rf ~/.claude`, `mv ~/.orca x`). */
function protectedOrAncestorHit(c, paths) {
    const hit = protectedHit(c, paths);
    if (hit)
        return hit;
    if (/(?:^|\/)\.claude$/.test(c))
        return { what: WHAT_CLAUDE, path: c };
    if (/(?:^|\/)plugins-data$/.test(c))
        return { what: WHAT_STORE, path: c };
    if (c === '' || c === '/')
        return { what: 'every protected settings file', path: c || '/' };
    for (const l of locations(paths))
        if (l.path.startsWith(`${c}/`))
            return { what: l.what, path: c };
    return null;
}
function globRegex(c) {
    let out = '';
    for (let i = 0; i < c.length; i += 1) {
        const ch = c[i];
        if (ch === '*') {
            if (c[i + 1] === '*') {
                out += '.*';
                i += 1;
            }
            else
                out += '[^/]*';
        }
        else if (ch === '?')
            out += '[^/]';
        else if (ch === '[') {
            const end = c.indexOf(']', i + 1);
            if (end > i) {
                out += `[${c.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
                i = end;
            }
            else
                out += '\\[';
        }
        else
            out += ch.replace(/[.+^${}()|\\]/g, '\\$&');
    }
    return new RegExp(`^${out}$`);
}
function ancestors(path) {
    const out = [];
    let p = path;
    while (p.includes('/')) {
        p = p.slice(0, p.lastIndexOf('/'));
        if (p)
            out.push(p);
    }
    return out;
}
/** A glob target (`rm ~/.claude/*`, `cp x .claude/sett*`): protected if it could match a
 *  protected path or a folder holding one. */
function globHit(c, paths, ancestor) {
    const re = globRegex(c);
    const firstGlob = c.search(/[*?[]/);
    const dir = c.slice(0, Math.max(0, c.lastIndexOf('/', firstGlob)));
    const candidates = new Map();
    for (const l of locations(paths)) {
        candidates.set(l.path, l.what);
        if (ancestor)
            for (const a of ancestors(l.path))
                candidates.set(a, l.what);
    }
    for (const suffix of ['/.claude/settings.json', '/.claude/settings.local.json', ...(ancestor ? ['/.claude'] : [])])
        candidates.set(`${dir}${suffix}`, WHAT_CLAUDE);
    if (/(?:^|\/)\.claude$/.test(dir))
        for (const name of ['/settings.json', '/settings.local.json'])
            candidates.set(`${dir}${name}`, WHAT_CLAUDE);
    for (const [candidate, what] of candidates)
        if (re.test(candidate))
            return { what, path: c };
    return null;
}
/** Whether writing `raw` (as typed, relative to `cwd`) reaches something protected. The hit
 *  names the path as typed, for the deny reason; matching is on the canonical form. */
function targetHit(raw, ctx, cwd, ancestor) {
    const c = canonical(raw, cwd, ctx.paths.home);
    if (/[*?[]/.test(c)) {
        const glob = globHit(c, ctx.paths, ancestor);
        return glob ? { ...glob, path: raw } : null;
    }
    const hit = ancestor ? protectedOrAncestorHit(c, ctx.paths) : protectedHit(c, ctx.paths);
    if (hit)
        return { ...hit, path: raw };
    if (ctx.realpath) {
        // The real path keeps its case: the file system resolves it, not the guard.
        const absolute = /^(?:[/~]|\$HOME|\$\{HOME\}|[A-Za-z]:[\\/])/.test(raw) ? raw.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, ctx.paths.home) : cwd ? `${cwd}/${raw}` : raw;
        const real = ctx.realpath(absolute);
        if (real) {
            const r = canonical(real, null, ctx.paths.home);
            const linked = r !== c ? protectedHit(r, ctx.paths) : null;
            if (linked)
                return { ...linked, path: `${raw} → ${real}` };
        }
    }
    return null;
}
/** Loosely: does this text (code, a whole line) name anything protected? Used where the guard
 *  cannot tell reads from writes (interpreters), and for lines it cannot parse (`$(…)`). */
function mentionsProtected(text, ctx) {
    const n = normalize(text).toLowerCase();
    const home = ctx.paths.home.toLowerCase();
    const expanded = home ? n.replace(/(^|[\s=:(,])(?:~|\$home|\$\{home\})(?=\/)/g, `$1${home}`) : n;
    if (STORE_RE.test(expanded) || CLAUDE_SETTINGS_LOOSE.test(expanded) || ORCA_NAMES.test(expanded))
        return true;
    for (const l of locations(ctx.paths))
        if (expanded.includes(l.path))
            return true;
    return false;
}
/** A shell line as commands: words (quotes honoured), the files redirected into (`>`, `>>`,
 *  `>|`, `&>`, `n>`), and any heredoc body. `substitution` says the line runs `$(…)`, backticks
 *  or `<(…)` / `>(…)`, which this does not parse. Not a shell: enough for the guard. */
function parseShell(line) {
    const commands = [];
    let cmd = { words: [], redirects: [], heredoc: '' };
    let word = '';
    let inWord = false;
    let quote = null;
    let substitution = false;
    let expect = null;
    const heredocs = [];
    const endWord = () => {
        if (inWord) {
            if (expect === 'redirect')
                cmd.redirects.push(word);
            else if (expect === 'heredoc') {
                const strip = word.startsWith('-');
                heredocs.push({ delimiter: word.replace(/^-/, ''), strip, cmd });
            }
            else if (expect !== 'skip')
                cmd.words.push(word);
            expect = null;
        }
        word = '';
        inWord = false;
    };
    const endCommand = () => {
        endWord();
        if (cmd.words.length || cmd.redirects.length)
            commands.push(cmd);
        cmd = { words: [], redirects: [], heredoc: '' };
    };
    for (let i = 0; i < line.length; i += 1) {
        const c = line[i];
        if (quote) {
            if (c === quote)
                quote = null;
            else if (c === '\\' && quote === '"' && i + 1 < line.length)
                word += line[++i];
            else {
                if (quote === '"' && ((c === '$' && line[i + 1] === '(') || c === '`'))
                    substitution = true;
                word += c;
            }
            continue;
        }
        if (c === '"' || c === "'") {
            quote = c;
            inWord = true;
        }
        else if (c === '\\' && i + 1 < line.length) {
            if (line[i + 1] !== '\n')
                word += line[i + 1];
            i += 1;
            inWord = inWord || line[i] !== '\n';
        }
        else if (c === ' ' || c === '\t')
            endWord();
        else if (c === '>' || (c === '<' && line[i + 1] !== '(')) {
            // An fd number (`2>`) or `&` (`&>`) just before belongs to the operator.
            if (inWord && /^(?:\d+|&)$/.test(word)) {
                word = '';
                inWord = false;
            }
            else
                endWord();
            if (c === '>' && line[i + 1] === '(') {
                substitution = true;
                continue;
            }
            if (c === '>') {
                if (line[i + 1] === '>' || line[i + 1] === '|')
                    i += 1;
                if (line[i + 1] === '&') {
                    // `>&2`, `>&-`: a duplicated descriptor; `>&file` writes a file.
                    i += 1;
                    const m = /^(\d+|-)(?![^\s;&|<>])/.exec(line.slice(i + 1));
                    if (m) {
                        i += m[0].length;
                        continue;
                    }
                }
                expect = 'redirect';
            }
            else if (line[i + 1] === '<' && line[i + 2] === '<') {
                i += 2;
                expect = 'skip';
            }
            else if (line[i + 1] === '<') {
                i += 1;
                expect = 'heredoc';
            }
            else
                expect = 'skip';
        }
        else if (c === '\n') {
            endCommand();
            // Heredoc bodies follow the line that opened them.
            while (heredocs.length) {
                const doc = heredocs.shift();
                const delimiter = doc.delimiter.replace(/^["']|["']$/g, '');
                let j = i + 1;
                const body = [];
                while (j <= line.length) {
                    const end = line.indexOf('\n', j);
                    const text = line.slice(j, end < 0 ? line.length : end);
                    j = end < 0 ? line.length + 1 : end + 1;
                    if ((doc.strip ? text.replace(/^\t+/, '') : text) === delimiter)
                        break;
                    body.push(text);
                }
                doc.cmd.heredoc += `${body.join('\n')}\n`;
                i = j - 1;
            }
        }
        else if (c === '&' && line[i + 1] === '>') {
            // `&>file`, `&>>file`: both streams into a file.
            endWord();
        }
        else if (c === ';' || c === '|' || c === '&') {
            if ((c === '&' || c === '|') && line[i + 1] === c)
                i += 1;
            else if (c === '|' && line[i + 1] === '&')
                i += 1;
            endCommand();
        }
        else if (c === '(' || c === ')') {
            if (c === '(' && line[i - 1] === '$')
                substitution = true;
            if (c === '(' && line[i - 1] === '<')
                substitution = true;
            endCommand();
        }
        else if (c === '`') {
            substitution = true;
            endWord();
        }
        else {
            word += c;
            inWord = true;
        }
    }
    endCommand();
    return { commands, substitution };
}
/** Programs that only read what they are given (redirects are checked separately). */
const READERS = new Set([
    'cat', 'bat', 'head', 'tail', 'less', 'more', 'ls', 'exa', 'eza', 'tree', 'stat', 'wc', 'jq', 'grep', 'egrep', 'fgrep', 'rg',
    'ag', 'file', 'shasum', 'sha1sum', 'sha256sum', 'md5', 'md5sum', 'cksum', 'diff', 'cmp', 'comm', 'od', 'xxd', 'hexdump',
    'strings', 'test', '[', 'realpath', 'readlink', 'dirname', 'basename', 'du', 'df', 'echo', 'printf', 'true', 'false',
    'pwd', 'sort', 'uniq', 'cut', 'tr', 'column', 'nl', 'fold', 'base64', 'plutil-print', 'which', 'type', 'whoami', 'id',
    'date', 'sleep', 'wait', 'jobs', 'git-status', 'lsof', 'ps', 'pgrep', 'mdls', 'getfattr', 'zcat', 'gzcat', 'unzip-l'
]);
/** Every argument is a write target. */
const WRITE_ALL = new Set([
    'rm', 'unlink', 'rmdir', 'truncate', 'touch', 'chmod', 'chown', 'chgrp', 'chflags', 'xattr', 'shred', 'srm', 'trash',
    'mkdir', 'setfacl', 'ln', 'mv', 'tee', 'sponge', 'mkfifo'
]);
/** The last argument (or `-t <dir>`) is the write target. */
const WRITE_LAST = new Set(['cp', 'install', 'rsync', 'scp', 'ditto', 'gcp']);
/** Code runners: the guard cannot tell what their code writes, so naming a protected path in it
 *  is refused. */
const OPAQUE = new Set([
    'python', 'python2', 'python3', 'node', 'nodejs', 'deno', 'bun', 'ruby', 'perl', 'php', 'lua', 'osascript', 'awk', 'gawk',
    'mawk', 'nawk', 'bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'eval', 'source', '.', 'xargs', 'parallel', 'swift', 'tclsh',
    'Rscript', 'pwsh', 'powershell', 'make', 'npx', 'tsx', 'ts-node', 'vim', 'nvim', 'vi', 'nano', 'emacs', 'ed', 'ex'
]);
/** Shells that run a script file given as their first argument. */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'source', '.']);
/** Shell keywords that lead a command (`then rm x`, `do cp a b`). */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{']);
/** Wrappers that run the rest of the line as the command. */
const WRAPPERS = new Set(['sudo', 'doas', 'nohup', 'time', 'command', 'builtin', 'exec', 'nice', 'caffeinate', 'timeout', 'gtimeout', 'stdbuf', 'chronic']);
/** git subcommands that only read. */
const GIT_READS = new Set([
    'status', 'log', 'diff', 'show', 'blame', 'ls-files', 'ls-tree', 'rev-parse', 'grep', 'cat-file', 'branch', 'remote',
    'config', 'describe', 'shortlog', 'reflog', 'fetch', 'tag', 'name-rev', 'merge-base', 'rev-list', 'for-each-ref', 'symbolic-ref',
    'show-ref', 'whatchanged', 'help', 'version', 'var', 'check-ignore', 'count-objects', 'fsck', 'push', 'commit', 'add', 'notes'
]);
/** Env variables the guard itself reads: a line that sets or unsets them is getting a nested
 *  session past the guard. */
const GUARD_ENV = new Set(['LOOMWRIGHT_CLAIM_GUARD', 'LOOMWRIGHT_GUARD_STORE', 'LOOMWRIGHT_CLAIM_OWNERS']);
/** The daily usage budget's marker: setting it is fine (stricter), removing or emptying it would
 *  start a session the budget takes for the owner's (docs/BUDGET.md). */
const BUDGET_MARKER = 'LOOMWRIGHT_UNATTENDED';
/** The owner's budget kill switch: only the owner sets it, at session start. */
const BUDGET_SWITCH = 'LOOMWRIGHT_BUDGET';
const SPECIAL = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '-']);
function positional(args) {
    const out = [];
    let flags = true;
    for (const a of args) {
        if (flags && a === '--') {
            flags = false;
            continue;
        }
        if (flags && a.startsWith('-') && a !== '-')
            continue;
        out.push(a);
    }
    return out;
}
function expandVars(word, vars) {
    return word.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (all, a, b) => {
        const name = (a ?? b);
        if (name === 'HOME')
            return all;
        const bound = vars.get(name);
        return bound && bound.sure && bound.values.length === 1 ? bound.values[0] : all;
    });
}
/** `$X`, `${X…}`, `$1`, `$@`: the variable references left in a word. */
const VAR_TOKEN = /\$\{[^}]*\}?|\$[A-Za-z_][A-Za-z0-9_]*|\$[0-9@*#?$!-]/g;
/** A variable whose name says it holds a settings, store or guard path (`$SETTINGS`, `$GUARD_DIR`). */
const PROTECTED_NAME = /settings|guard|store|profile|plugins_?data|agent_?hooks/i;
function varName(token) {
    const m = /^\$\{?[#!]?([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(token);
    return m ? m[1] : '';
}
/** A write target the guard could not fully resolve (`> $S/f`, `cp x "$D/y"`): protected only when
 *  the word itself could be a protected path. A protected path named elsewhere on the line (a
 *  commit message, a printf argument) does not make an unknown target protected. It is when:
 *  - the word itself names a protected path (`${X:-~/.claude/settings.json}`, `$R/.claude/settings.json`);
 *  - a value the variable was given earlier on the line is protected (`F=~/.claude/settings.json cmd; … > $F`);
 *  - the variable is bound to text the guard cannot see (`for f in …`, `read f`, `$1`) and the
 *    line names a protected path, which it may be fed;
 *  - the literal text after the last variable is the tail of a protected path (`$X/settings.json`,
 *    `$D/profiles/p/x.db`, `rm -rf $X/.claude`), or the text before the first one is a folder
 *    holding one (`~/.claude/$F`, `$HOME/$F`);
 *  - the word is only variables and one's name says settings, store or guard (`> "$SETTINGS"`). */
function unresolvedHit(raw, vars, lineMentions, ctx, cwd, ancestor) {
    const paths = ctx.paths;
    const what = 'a protected settings file, through a variable the guard cannot resolve';
    const hit = { what, path: raw };
    const word = paths.home ? raw.replace(/\$HOME(?![A-Za-z0-9_])|\$\{HOME\}/g, paths.home) : raw;
    if (mentionsProtected(word, ctx))
        return hit;
    const tokens = word.match(VAR_TOKEN) ?? [];
    for (const token of tokens) {
        const name = varName(token);
        const bound = vars.get(name);
        if ((bound?.dynamic || /^[0-9@*#?$!-]$/.test(name)) && lineMentions)
            return hit;
        for (const value of bound?.values ?? []) {
            const candidate = word.split(token).join(value);
            const known = !/\$/.test(candidate.replace(/^(?:\$HOME|\$\{HOME\})(?=\/|$)/, ''));
            if (known ? targetHit(candidate, ctx, cwd, ancestor) : mentionsProtected(candidate, ctx))
                return hit;
        }
    }
    const pieces = word.split(VAR_TOKEN);
    const prefix = pieces[0];
    const tail = normalize(pieces[pieces.length - 1]).toLowerCase();
    const files = locations(paths).filter((l) => !l.dir).map((l) => l.path);
    const dirs = locations(paths).filter((l) => l.dir).map((l) => l.path);
    if (tail) {
        if (STORE_RE.test(tail) || CLAUDE_SETTINGS_RE.test(tail) || /(?:^|\/)settings[^/]*\.json$/.test(tail))
            return hit;
        // A tail with no `/` completes a file name the variable starts (`${D}settings.json`); an
        // extension alone (`$OUT.json`) says nothing.
        const stem = tail.replace(/\/+$/, '');
        if (files.some((f) => (tail.includes('/') || !/^\.?[a-z0-9]+$/.test(tail)) && f.endsWith(tail)))
            return hit;
        if (ancestor && stem.includes('/') && files.some((f) => f.includes(`${stem}/`)))
            return hit;
        if (ancestor && /(?:^|\/)(?:\.claude|plugins-data)\/*$/.test(tail))
            return hit;
        for (const d of dirs) {
            // Each tail of the folder's path, its last segment at least (`/profiles`, `/hooks/claim-guard`).
            for (let k = d.lastIndexOf('/'); k >= 0; k = k > 0 ? d.lastIndexOf('/', k - 1) : -1) {
                const s = d.slice(k);
                if (s.length > 1 && (tail.includes(`${s}/`) || tail.endsWith(s)))
                    return hit;
                if (k === 0)
                    break;
            }
        }
    }
    else if (!prefix && tokens.some((t) => PROTECTED_NAME.test(varName(t))))
        return hit;
    if (prefix && (cwd || /^(?:[/~]|[A-Za-z]:[\\/])/.test(prefix))) {
        // The literal folder the variable lands in, and the start of the name it completes.
        const cut = prefix.replace(/\\/g, '/').lastIndexOf('/');
        const folder = canonical(cut >= 0 ? prefix.slice(0, cut + 1) || '/' : '.', cwd, paths.home);
        const partial = (cut >= 0 ? prefix.slice(cut + 1) : prefix).toLowerCase();
        const under = (p) => (folder === '/' ? p.startsWith('/') && p.slice(1) : p.startsWith(`${folder}/`) && p.slice(folder.length + 1));
        for (const l of [...files, ...dirs]) {
            const rest = under(l);
            if (rest !== false && rest.startsWith(partial))
                return hit;
        }
        if (/(?:^|\/)\.claude$/.test(folder) && ('settings'.startsWith(partial) || partial.startsWith('settings')))
            return hit;
        if (/(?:^|\/)plugins-data$/.test(folder))
            return hit;
    }
    return null;
}
const SUB_PREFIX = '__lwsub';
const SUB_REF = new RegExp(`\\$\\{(${SUB_PREFIX}\\d+)\\}`, 'g');
/** The index of the `)` closing a `(` opened just before `start`, or -1. Quotes and nested
 *  substitutions are honoured. */
function closeParen(line, start) {
    let depth = 1;
    let quote = null;
    for (let i = start; i < line.length; i += 1) {
        const c = line[i];
        if (quote === "'") {
            if (c === "'")
                quote = null;
            continue;
        }
        if (c === '\\') {
            i += 1;
            continue;
        }
        if (c === '"') {
            quote = quote ? null : '"';
            continue;
        }
        if (quote) {
            if (c === '$' && line[i + 1] === '(') {
                const end = closeParen(line, i + 2);
                if (end < 0)
                    return -1;
                i = end;
            }
            continue;
        }
        if (c === "'")
            quote = "'";
        else if (c === '(')
            depth += 1;
        else if (c === ')') {
            depth -= 1;
            if (depth === 0)
                return i;
        }
    }
    return -1;
}
/** The line with each outermost substitution replaced by `${__lwsubN}`, and what each one runs.
 *  Single-quoted text is literal and stays. Null when a substitution does not close (the guard then
 *  cannot read the line). Nested substitutions are left inside their parent's `inner`. */
function extractSubstitutions(line) {
    let out = '';
    const subs = [];
    let quote = null;
    const add = (inner, text) => {
        const name = `${SUB_PREFIX}${subs.length}`;
        subs.push({ name, inner, text });
        out += `\${${name}}`;
    };
    for (let i = 0; i < line.length; i += 1) {
        const c = line[i];
        if (quote === "'") {
            if (c === "'")
                quote = null;
            out += c;
            continue;
        }
        if (c === '\\' && i + 1 < line.length) {
            out += c + line[i + 1];
            i += 1;
            continue;
        }
        if (c === '"')
            quote = quote ? null : '"';
        else if (c === "'" && !quote)
            quote = "'";
        else if ((c === '$' && line[i + 1] === '(') || (!quote && (c === '<' || c === '>') && line[i + 1] === '(')) {
            const end = closeParen(line, i + 2);
            if (end < 0)
                return null;
            add(line.slice(i + 2, end), line.slice(i, end + 1));
            i = end;
            continue;
        }
        else if (c === '`') {
            let j = i + 1;
            let inner = '';
            while (j < line.length && line[j] !== '`') {
                if (line[j] === '\\' && j + 1 < line.length) {
                    inner += '`\\$'.includes(line[j + 1]) ? line[j + 1] : line[j] + line[j + 1];
                    j += 2;
                }
                else
                    inner += line[j++];
            }
            if (j >= line.length)
                return null;
            add(inner, line.slice(i, j + 1));
            i = j;
            continue;
        }
        out += c;
    }
    return { line: out, subs };
}
/** How deep substitutions inside substitutions are read before the guard treats the rest as unreadable. */
const MAX_SUB_DEPTH = 8;
/** The worker requests only the owner's panel may make: they write the store. */
exports.OWNER_REQUESTS = /^(?:project\.(?:save|remove|approvePush)|receivers\.set|proposals\.(?:decide|pin))$/;
/** `orca plugin dev request <dir> <an owner request> …`: the owner's panel path, run by an agent;
 *  and `orca plugin disable|uninstall loomwright-orca`. */
function orcaDenial(words) {
    const at = words.findIndex((w) => w === 'orca' || /\/orca$/.test(w));
    if (at < 0)
        return false;
    const rest = words.slice(at + 1);
    if (rest[0] !== 'plugin')
        return false;
    if (rest[1] === 'dev' && rest[2] === 'request' && rest.some((w) => exports.OWNER_REQUESTS.test(w)))
        return true;
    if (['disable', 'uninstall', 'remove'].includes(rest[1] ?? '') && rest.some((w) => w.toLowerCase().includes(exports.PLUGIN_KEY)))
        return true;
    return false;
}
exports.PAIR_DENY = 'Loomwright settings guard: agents may not run `orca pair` or `orca serve reset-identity`. A client paired from ' +
    'a terminal answers Orca items as the owner, and phone approval trusts owner answers from pinned devices ' +
    '(docs/PHONE-APPROVAL.md in loomwright-orca). The owner pairs devices from a plain terminal, outside Claude Code.';
/** `orca pair …` (mints a pairing offer; a client paired that way answers as the owner) and
 *  `orca serve reset-identity`. Asking for `--help` is a read. */
function orcaPairDenial(words) {
    const at = words.findIndex((w) => w === 'orca' || /\/orca$/.test(w));
    if (at < 0)
        return false;
    const rest = words.slice(at + 1);
    if (rest.includes('--help') || rest.includes('-h'))
        return false;
    if (rest[0] === 'pair')
        return true;
    return rest[0] === 'serve' && rest.includes('reset-identity');
}
/** `cp a b dir`, `mv a dir`: the destination itself (a file it replaces), and `dir/<name of each
 *  source>` for when it is a folder. A folder that only holds settings is not itself a target. */
function intoDest(dest, sources) {
    const out = [{ raw: dest, ancestor: false }];
    for (const source of sources) {
        const name = source.replace(/\/+$/, '').replace(/^.*\//, '');
        if (name && name !== '.' && name !== '..')
            out.push({ raw: `${dest.replace(/\/+$/, '')}/${name}`, ancestor: true });
    }
    return out;
}
function denyText(command, hit) {
    if (hit.what === WHAT_STORE)
        return exports.SETTINGS_DENY;
    return (`Loomwright settings guard: \`${command.slice(0, 200)}\` would change ${hit.what} (${hit.path}). Agents may read ` +
        'these files but not change them, so a session cannot widen its own permissions or turn the guard off. The owner ' +
        'changes them from a plain terminal, outside Claude Code (docs/GUARD.md in loomwright-orca).');
}
// --- The sanctioned update ---------------------------------------------------------------------
const UPDATE_SCRIPT = 'update.sh';
/** The installed `<checkout>/hooks/claim-guard` folder a script path (as typed, relative to
 *  `cwd`) is inside, or null. */
function guardDirOf(raw, cwd, paths) {
    const c = canonical(raw, cwd, paths.home);
    return paths.guard.find((g) => inside(c, canonical(g, null, paths.home))) ?? null;
}
/** Whether this whole line is exactly the sanctioned update of an installed guard:
 *  `bash <checkout>/hooks/claim-guard/update.sh` or `<checkout>/hooks/claim-guard/update.sh`,
 *  quoted or not, `~` allowed, nothing else: no arguments, no env prefix or wrapper, no
 *  redirect, pipe, chain, subshell, substitution, glob, variable or comment. update.sh itself only
 *  moves the checkout to a CI-green fast-forward of origin/main (docs/GUARD.md). Returns the
 *  checkout's guard folder, or null. */
function guardUpdateCommand(line, ctx) {
    const text = line.replace(/[\r\n]+$/, '').trim();
    // Any shell syntax beyond words and quotes: not the exact form. (A path holding one of these
    // characters cannot be updated this way; install the guard from a plainer path.)
    if (!text || /[;&|()<>`$\\\n\r#*?[\]{}!=]/.test(text))
        return null;
    const { commands, substitution } = parseShell(text);
    if (substitution || commands.length !== 1)
        return null;
    const [command] = commands;
    if (command.redirects.length || command.heredoc)
        return null;
    const words = command.words;
    const script = words.length === 1 ? words[0] : words.length === 2 && words[0] === 'bash' ? words[1] : null;
    if (!script)
        return null;
    const c = canonical(script, ctx.cwd, ctx.paths.home);
    return ctx.paths.guard.find((g) => c === canonical(`${g}/${UPDATE_SCRIPT}`, null, ctx.paths.home)) ?? null;
}
/** The deny reason when this shell line would change a protected file, else null. */
function shellDenial(line, ctx) {
    // The one way an agent may change an installed guard's checkout: its own update.sh, exactly.
    if (guardUpdateCommand(line, ctx))
        return null;
    return lineDenial(line, ctx, ctx.cwd, new Map(), mentionsProtected(line, ctx), 0);
}
/** One shell line (the tool call's, or a substitution's inner command), run from `startCwd` with
 *  the variables the enclosing line had set (`inherited`). `mentions` says the whole tool call
 *  names a protected path, which an unresolvable target may then be fed.
 *
 *  A substitution is read like any other command: its inner command is checked for writes, and its
 *  output stands in the outer line as a variable the guard cannot resolve (`${__lwsubN}`). So
 *  `s=$(jq … ~/.claude/settings.json)` and `grep x "$(echo ~/.claude/settings.json)"` stay reads,
 *  while `> "$(echo ~/.claude/settings.json)"`, `tee "$s"` after it, and `eval "$(…)"` are refused. */
function lineDenial(line, ctx, startCwd, inherited, mentions, depth) {
    const extracted = depth < MAX_SUB_DEPTH ? extractSubstitutions(line) : null;
    const parsedLine = extracted ? extracted.line : line;
    const subs = extracted ? extracted.subs : [];
    const { commands, substitution } = parseShell(parsedLine);
    const paths = ctx.paths;
    if (!extracted && substitution && mentions) {
        // A substitution that does not close, or nested past MAX_SUB_DEPTH: the guard cannot read it.
        return denyText(line, { what: 'a protected settings file, through a command substitution the guard cannot read', path: '$(…)' });
    }
    /** Text as typed: each `${__lwsubN}` put back as the substitution it stands for. */
    const restore = (text) => (subs.length ? text.replace(SUB_REF, (all, name) => subs.find((s) => s.name === name)?.text ?? all) : text);
    const guardEnv = (name) => `Loomwright settings guard: \`${line.slice(0, 200)}\` sets ${name}, which the claim guard reads, so a session it ` +
        'starts would run with the guard changed or off. Only the owner sets it, outside Claude Code (docs/GUARD.md).';
    const budgetEnv = (name, how) => `Loomwright settings guard: \`${line.slice(0, 200)}\` ${how} ${name}, which the daily usage budget reads, so a ` +
        'session it starts would run past the budget. Only the owner changes it, outside Claude Code (docs/BUDGET.md).';
    let cwd = startCwd;
    const vars = new Map(inherited);
    // A substitution's output is text the guard cannot see.
    for (const sub of subs)
        vars.set(sub.name, { values: [], sure: false, dynamic: true });
    const bindDynamic = (names) => {
        for (const name of names)
            if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
                vars.set(name, { values: vars.get(name)?.values ?? [], sure: false, dynamic: true });
    };
    const checked = new Set();
    /** Each substitution's inner command, checked once, from where it runs. */
    const checkSubs = (text, at) => {
        for (const match of text.matchAll(SUB_REF)) {
            const sub = subs.find((s) => s.name === match[1]);
            if (!sub || checked.has(sub.name))
                continue;
            checked.add(sub.name);
            const refused = lineDenial(sub.inner, ctx, at, vars, mentions, depth + 1);
            if (refused)
                return refused;
        }
        return null;
    };
    for (const command of commands) {
        // Substitutions run before the command that holds them, in the same folder.
        const inner = checkSubs([...command.words, ...command.redirects, command.heredoc].join('\n'), cwd);
        if (inner)
            return inner;
        let words = command.words.map((w) => expandVars(w, vars));
        // Redirects expand like words: before this command's own `X=1` prefix takes effect.
        const redirects = command.redirects.map((r) => expandVars(r, vars));
        const text = restore(words.join(' '));
        if (orcaDenial(words))
            return exports.SETTINGS_DENY;
        if (orcaPairDenial(words))
            return exports.PAIR_DENY;
        // Leading assignments: a bare `X=1` (later commands see it) or `X=1 cmd` (only cmd does).
        let i = 0;
        const prefixes = [];
        const assign = (word, sure) => {
            const name = word.slice(0, word.indexOf('='));
            if (GUARD_ENV.has(name))
                return guardEnv(name);
            const value = word.slice(word.indexOf('=') + 1);
            if (name === BUDGET_SWITCH)
                return budgetEnv(name, 'sets');
            if (name === BUDGET_MARKER && !value.replace(/^['"]|['"]$/g, '').trim())
                return budgetEnv(name, 'empties');
            // The guard does not follow `&&`, `||` or `if`, so a variable given another value may hold
            // either: it stays resolved only while every assignment agrees.
            const before = vars.get(name);
            const values = [...new Set([...(before?.values ?? []), value])];
            // `s=$(…)`, `x=$f` (f a loop variable): it holds text the guard cannot see.
            const fed = (value.match(VAR_TOKEN) ?? []).some((t) => vars.get(varName(t))?.dynamic);
            const dynamic = (before?.dynamic ?? false) || fed;
            vars.set(name, { values, sure: sure && values.length === 1 && !dynamic && (before?.sure ?? true), dynamic });
            return null;
        };
        while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))
            prefixes.push(words[i++]);
        for (const word of prefixes) {
            const refused = assign(word, i === words.length);
            if (refused)
                return refused;
        }
        for (;;) {
            const w = (words[i] ?? '').replace(/^.*\//, '');
            if (w === 'env') {
                i += 1;
                while (i < words.length && (words[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) {
                    if (words[i] === '-u' && GUARD_ENV.has(words[i + 1] ?? ''))
                        return guardEnv(words[i + 1]);
                    if (words[i] === '-u' && words[i + 1] === BUDGET_MARKER)
                        return budgetEnv(BUDGET_MARKER, 'unsets');
                    if (/^[A-Za-z_]/.test(words[i])) {
                        const refused = assign(words[i], false);
                        if (refused)
                            return refused;
                    }
                    i += words[i] === '-u' ? 2 : 1;
                }
            }
            else if (w === 'unset') {
                const hit = words.slice(i + 1).find((a) => GUARD_ENV.has(a));
                if (hit)
                    return guardEnv(hit);
                if (words.slice(i + 1).includes(BUDGET_MARKER))
                    return budgetEnv(BUDGET_MARKER, 'unsets');
                i = words.length;
            }
            else if (KEYWORDS.has(words[i] ?? '')) {
                // `if cmd`, `do cmd`, `while read f`: the command after the keyword is the one that runs.
                i += 1;
            }
            else if (WRAPPERS.has(w)) {
                i += 1;
                while (i < words.length && words[i].startsWith('-'))
                    i += ['-u', '-g', '-n', '-s', '-k'].includes(words[i]) ? 2 : 1;
                if (w === 'timeout' || w === 'gtimeout')
                    i += 1;
            }
            else if (w === 'export' || w === 'declare' || w === 'local' || w === 'readonly') {
                // `export -n X` / `declare +x X` stop exporting it: for the marker, the same as unsetting.
                const unexport = words.slice(i + 1).some((a) => a === '-n' || a === '+x');
                for (const a of words.slice(i + 1)) {
                    if (GUARD_ENV.has(a))
                        return guardEnv(a);
                    if (a === BUDGET_SWITCH)
                        return budgetEnv(a, 'exports');
                    if (a === BUDGET_MARKER && unexport)
                        return budgetEnv(a, 'unexports');
                    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) {
                        const refused = assign(a, true);
                        if (refused)
                            return refused;
                    }
                }
                i = words.length;
            }
            else
                break;
        }
        words = words.slice(i);
        const program = (words[0] ?? '').replace(/^.*\//, '');
        const args = words.slice(1);
        // Write targets of this command: redirects first, then by program.
        const writes = redirects
            .filter((r) => !SPECIAL.has(r) && !/^&?\d+$/.test(r))
            .map((raw) => ({ raw, ancestor: false }));
        let opaque = false;
        if (program === 'cd' || program === 'pushd') {
            const to = args[0] && args[0] !== '-' ? args[0] : '~';
            cwd = canonical(to, cwd, paths.home);
        }
        else if (program === '') {
            // Assignments or a bare redirect only.
        }
        else if (program === 'case') {
            // `case WORD in`: matches a word; the pattern's `)` ends it, so the branch is its own command.
        }
        else if (program === 'for' || program === 'select') {
            // `for f in …`: f holds each listed word, which the body may write to.
            bindDynamic([args[0] ?? '']);
        }
        else if (program === 'read' || program === 'mapfile' || program === 'readarray' || program === 'getopts') {
            bindDynamic(positional(args));
        }
        else if (/(?:^|\/)hooks\/claim-guard\/(?:un)?install\.sh$/.test(canonical(words[0], cwd, paths.home)) ||
            ((OPAQUE.has(program)) && args.some((a) => /(?:^|\/)claim-guard\/(?:un)?install\.sh$/.test(canonical(a, cwd, paths.home))))) {
            // The guard's own installer: an agent may dry-run it, or point it at a file of its own.
            if (!args.includes('--dry-run')) {
                const at = args.indexOf('--settings');
                const target = at >= 0 && args[at + 1] ? args[at + 1] : `${paths.home || '~'}/.claude/settings.json`;
                const hit = targetHit(target, ctx, cwd, false) ?? (at < 0 ? { what: WHAT_CLAUDE, path: '~/.claude/settings.json' } : null);
                if (hit)
                    return denyText(text, hit);
            }
            continue;
        }
        else if ((words[0].includes('/') && guardDirOf(words[0], cwd, paths)) ||
            (SHELLS.has(program) && positional(args)[0] !== undefined && !args.includes('-c') && guardDirOf(positional(args)[0], cwd, paths))) {
            // A script of the installed guard (update.sh, build.sh, …) run any other way than the exact
            // update form above: with arguments, chained, piped, after a `cd`, or from another shell.
            return denyText(text, {
                what: `${WHAT_GUARD} (only \`bash <checkout>/hooks/claim-guard/update.sh\`, alone and with no arguments, may run its scripts)`,
                path: positional(args)[0] && SHELLS.has(program) ? positional(args)[0] : words[0]
            });
        }
        else if (READERS.has(program)) {
            // Reads only.
        }
        else if (WRITE_ALL.has(program)) {
            const files = positional(args);
            if (program === 'mv' && files.length >= 2) {
                // The sources go away (a folder holding settings counts); the destination gets their names.
                for (const a of files.slice(0, -1))
                    writes.push({ raw: a, ancestor: true });
                writes.push(...intoDest(files.slice(-1)[0], files.slice(0, -1)));
            }
            else {
                // Creating a folder or touching one cannot change a settings file in it: only an exact hit.
                const ancestor = !['tee', 'sponge', 'mkdir', 'touch', 'mkfifo'].includes(program);
                for (const a of files)
                    writes.push({ raw: a, ancestor });
            }
        }
        else if (WRITE_LAST.has(program)) {
            const t = args.findIndex((a) => a === '-t' || a === '--target-directory');
            const inline = args.find((a) => a.startsWith('--target-directory='));
            const files = positional(args);
            const dest = t >= 0 ? args[t + 1] : inline ? inline.slice(inline.indexOf('=') + 1) : files.slice(-1)[0];
            const sources = t >= 0 ? files.filter((f) => f !== dest) : inline ? files : files.slice(0, -1);
            // rsync and ditto merge whole trees into the destination: any folder holding settings counts.
            if (dest && sources.length >= 1) {
                if (program === 'rsync' || program === 'ditto')
                    writes.push({ raw: dest, ancestor: true });
                else
                    writes.push(...intoDest(dest, sources));
            }
            // rsync --remove-source-files / --delete reach the sources too.
            if (program === 'rsync' && args.some((a) => a === '--remove-source-files'))
                for (const a of positional(args))
                    writes.push({ raw: a, ancestor: true });
        }
        else if (program === 'sed' || program === 'gsed' || program === 'yq') {
            if (args.some((a) => a === '--in-place' || a.startsWith('--in-place=') || a === '--inplace' || /^-[A-Za-z]*i/.test(a))) {
                for (const a of positional(args))
                    writes.push({ raw: a, ancestor: false });
            }
        }
        else if (program === 'perl' && args.some((a) => /^-[A-Za-z]*i/.test(a))) {
            for (const a of positional(args))
                writes.push({ raw: a, ancestor: false });
            opaque = true;
        }
        else if (program === 'dd') {
            for (const a of args)
                if (a.startsWith('of='))
                    writes.push({ raw: a.slice(3), ancestor: false });
        }
        else if (program === 'sqlite3') {
            const readonly = args.includes('-readonly') || args.some((a) => /[?&]mode=ro\b/.test(a));
            const db = positional(args)[0];
            if (!readonly && db)
                writes.push({ raw: db.replace(/^file:/, '').replace(/\?.*$/, ''), ancestor: false });
        }
        else if (program === 'find') {
            if (args.some((a) => ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprintf', '-fls', '-fprint0'].includes(a))) {
                for (const a of args) {
                    if (a.startsWith('-') || a === '(' || a === '!')
                        break;
                    writes.push({ raw: a, ancestor: true });
                }
            }
        }
        else if (program === 'git') {
            let j = 0;
            let gitDir = cwd ? canonical(cwd, null, paths.home) : null;
            while (j < args.length && args[j].startsWith('-')) {
                if (args[j] === '-C')
                    gitDir = canonical(args[++j] ?? '.', gitDir, paths.home);
                else if (args[j] === '-c')
                    j += 1;
                j += 1;
            }
            const sub = args[j] ?? '';
            if (!GIT_READS.has(sub)) {
                for (const a of positional(args.slice(j + 1)))
                    writes.push({ raw: a, ancestor: false });
                const checkout = gitDir ? paths.guardCheckouts.map((g) => canonical(g, null, paths.home)).find((g) => inside(gitDir, g)) : undefined;
                if (checkout && sub)
                    return denyText(text, { what: `${WHAT_GUARD}'s checkout (git ${sub} rewrites its files)`, path: checkout });
            }
        }
        else if (program === 'claude') {
            const at = args.findIndex((a) => a === '--setting-sources' || a.startsWith('--setting-sources='));
            if (at >= 0) {
                const value = args[at].includes('=') ? args[at].slice(args[at].indexOf('=') + 1) : args[at + 1] ?? '';
                if (!value.split(',').map((s) => s.trim()).includes('user')) {
                    return denyText(text, { what: `${WHAT_CLAUDE}: --setting-sources without user drops the user hooks, the guard among them`, path: '~/.claude/settings.json' });
                }
            }
        }
        else if (OPAQUE.has(program) || /^python\d/.test(program)) {
            opaque = true;
        }
        else {
            // Unknown program: a protected path among its arguments counts as a write (`vim x`, `code x`).
            for (const a of positional(args))
                if (!/\s/.test(a))
                    writes.push({ raw: a, ancestor: false });
        }
        for (const w of writes) {
            if (/\$/.test(w.raw.replace(/^(?:\$HOME|\$\{HOME\})(?=\/|$)/, ''))) {
                const hit = unresolvedHit(w.raw, vars, mentions, ctx, cwd, w.ancestor);
                if (hit)
                    return denyText(text, hit);
                continue;
            }
            const hit = targetHit(w.raw, ctx, cwd, w.ancestor);
            if (hit)
                return denyText(text, hit);
        }
        if (opaque) {
            // xargs and parallel take their arguments from the pipe: the whole line is their code.
            const code = program === 'xargs' || program === 'parallel' ? line : `${text}\n${restore(command.heredoc)}`;
            const here = cwd ? canonical(cwd, null, paths.home) : '';
            const inProtected = !!here && (protectedHit(here, paths) !== null || /(?:^|\/)\.claude(?:\/|$)/.test(here));
            if (mentionsProtected(code, ctx) || (inProtected && /settings|storage|profile|\.json|\.db/i.test(code))) {
                return denyText(text, { what: 'a protected settings file (named in code the guard cannot read)', path: 'see the command' });
            }
        }
    }
    // Substitutions no command holds as a word (`wc < $(…)`, `cat <(…)` after a dropped `<`).
    return checkSubs(parsedLine, startCwd);
}
// --- Tool calls ----------------------------------------------------------------------------------
/** Tools that cannot change a file. */
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'TodoWrite']);
const SHELL_TOOLS = new Set(['Bash', 'shell', 'exec_command', 'local_shell']);
/** Fields file tools name their target in (Claude Code's Write / Edit / MultiEdit / NotebookEdit,
 *  and the common MCP spellings). Content fields are not read: a doc may mention the path. */
const PATH_KEYS = new Set(['file_path', 'notebook_path', 'path', 'filePath', 'filename', 'target', 'destination', 'source']);
/** The paths a file tool call targets: path fields at any depth, and the file headers of a patch
 *  (`*** Update File: …`, `+++ b/…`). */
function targetPaths(value, out = [], depth = 0) {
    if (depth > 4 || out.length > 200)
        return out;
    if (typeof value === 'string') {
        for (const match of value.matchAll(/^(?:\*\*\* (?:Add|Update|Delete) File:|\*\*\* Move to:|\+\+\+|---) +(.+)$/gm)) {
            out.push(match[1].replace(/^[ab]\//, ''));
        }
    }
    else if (Array.isArray(value))
        for (const item of value)
            targetPaths(item, out, depth + 1);
    else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
            if (PATH_KEYS.has(key) && typeof item === 'string')
                out.push(item);
            else
                targetPaths(item, out, depth + 1);
        }
    }
    return out;
}
function commandText(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return null;
    const command = input.command;
    if (typeof command === 'string')
        return command;
    if (Array.isArray(command) && command.every((c) => typeof c === 'string'))
        return command.join(' ');
    return null;
}
exports.SETTINGS_DENY = 'Loomwright settings guard: that would change the plugin\'s own settings store ' +
    `(<Orca user data>/plugins-data/[<source>.]${exports.PLUGIN_KEY}/), which holds each project's merge rule. Agents may ` +
    'read it but not change it; the owner changes project settings in the Loomwright panel ' +
    '(docs/PROJECTS.md in loomwright-orca).';
/** The deny reason when this tool call would change a protected file, else null. Without a
 *  context only the root-agnostic patterns apply (the plugin store, `.claude/settings*.json`). */
function settingsWriteDenial(tool, input, ctx) {
    const context = ctx ?? { paths: NO_PATHS, cwd: null };
    if (!tool || READ_TOOLS.has(tool))
        return null;
    if (SHELL_TOOLS.has(tool)) {
        const line = commandText(input);
        return line === null ? null : shellDenial(line, context);
    }
    // Write, Edit, MultiEdit, NotebookEdit, apply_patch, MCP file tools…: a target path protected.
    for (const path of targetPaths(input)) {
        const hit = targetHit(path, context, context.cwd, false);
        if (hit)
            return denyText(`${tool} ${path}`, hit);
    }
    return null;
}
/** For terminal.send: the text an Orca terminal is about to run. */
function settingsLineDenial(line, ctx) {
    return settingsWriteDenial('Bash', { command: line }, ctx);
}
