/* The file system of the terminal. It lives in memory, and store.js keeps a
   copy in the browser so files are still there on the next visit. */

export class FsError extends Error {
    constructor(code, path) {
        const text = {
            ENOENT: "No such file or directory",
            EEXIST: "File exists",
            ENOTDIR: "Not a directory",
            EISDIR: "Is a directory",
            ENOTEMPTY: "Directory not empty",
            EINVAL: "Invalid argument",
            EROFS: "Read-only file",
        }[code] || code;
        super(path ? `${path}: ${text}` : text);
        this.code = code;
        this.reason = text;
        this.path = path;
    }
}

const now = () => Date.now();
const newDir = (mtime = now(), mode = 0o755) => ({ type: "dir", children: new Map(), mtime, mode });
const newFile = (data, mtime = now(), mode = 0o644) => ({ type: "file", data, mtime, mode });

export class VFS {
    constructor() {
        /* The rights a new file or folder does not get: the umask of the shell. */
        this.umask = 0o022;
        this.root = newDir();
        this.onChange = null;
    }

    changed() { if (this.onChange) this.onChange(); }

    /** An absolute, clean path for a path typed by the user. */
    resolve(path, cwd = "/") {
        const parts = [];
        const all = (path.startsWith("/") ? path : cwd + "/" + path).split("/");
        for (const part of all) {
            if (part === "" || part === ".") continue;
            if (part === "..") parts.pop(); else parts.push(part);
        }
        return "/" + parts.join("/");
    }

    static split(abs) {
        const at = abs.lastIndexOf("/");
        return [at <= 0 ? "/" : abs.slice(0, at), abs.slice(at + 1)];
    }

    lookup(abs) {
        let node = this.root;
        for (const part of abs.split("/")) {
            if (part === "") continue;
            if (node.type !== "dir") return null;
            node = node.children.get(part);
            if (!node) return null;
        }
        return node;
    }

    exists(abs) { return this.lookup(abs) !== null; }
    isDir(abs) { const node = this.lookup(abs); return !!node && node.type === "dir"; }
    isFile(abs) { const node = this.lookup(abs); return !!node && node.type === "file"; }

    stat(abs) {
        const node = this.lookup(abs);
        if (!node) throw new FsError("ENOENT", abs);
        return { type: node.type, size: node.type === "file" ? node.data.length : node.children.size, mtime: node.mtime, mode: node.mode, owner: node.owner || "kali", group: node.group || "kali" };
    }

    parentOf(abs) {
        const [dir, name] = VFS.split(abs);
        const parent = this.lookup(dir);
        if (!parent) throw new FsError("ENOENT", abs);
        if (parent.type !== "dir") throw new FsError("ENOTDIR", dir);
        if (!name) throw new FsError("EINVAL", abs);
        return [parent, name];
    }

    readFile(abs) {
        const node = this.lookup(abs);
        if (!node) throw new FsError("ENOENT", abs);
        if (node.type === "dir") throw new FsError("EISDIR", abs);
        return node.data;
    }

    writeFile(abs, data, { append = false, mode } = {}) {
        const [parent, name] = this.parentOf(abs);
        const old = parent.children.get(name);
        if (old && old.type === "dir") throw new FsError("EISDIR", abs);
        if (old && append) {
            const all = new Uint8Array(old.data.length + data.length);
            all.set(old.data); all.set(data, old.data.length);
            old.data = all; old.mtime = now();
        } else if (old) {
            old.data = data; old.mtime = now();
            if (mode !== undefined) old.mode = mode;
        } else {
            parent.children.set(name, newFile(data, now(), mode === undefined ? 0o666 & ~this.umask : mode));
            parent.mtime = now();
        }
        this.changed();
    }

    mkdir(abs, { parents = false } = {}) {
        if (abs === "/") { if (parents) return; throw new FsError("EEXIST", abs); }
        if (parents) {
            let node = this.root;
            for (const part of abs.split("/")) {
                if (part === "") continue;
                let next = node.children.get(part);
                if (!next) { next = newDir(now(), 0o777 & ~this.umask); node.children.set(part, next); node.mtime = now(); }
                if (next.type !== "dir") throw new FsError("ENOTDIR", abs);
                node = next;
            }
        } else {
            const [parent, name] = this.parentOf(abs);
            if (parent.children.has(name)) throw new FsError("EEXIST", abs);
            parent.children.set(name, newDir(now(), 0o777 & ~this.umask));
            parent.mtime = now();
        }
        this.changed();
    }

    readdir(abs) {
        const node = this.lookup(abs);
        if (!node) throw new FsError("ENOENT", abs);
        if (node.type !== "dir") throw new FsError("ENOTDIR", abs);
        return [...node.children.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    }

    remove(abs, { recursive = false } = {}) {
        if (abs === "/") throw new FsError("EINVAL", abs);
        const [parent, name] = this.parentOf(abs);
        const node = parent.children.get(name);
        if (!node) throw new FsError("ENOENT", abs);
        if (node.type === "dir" && node.children.size && !recursive) throw new FsError("ENOTEMPTY", abs);
        parent.children.delete(name);
        parent.mtime = now();
        this.changed();
    }

    rename(from, to) {
        if (to === from) return;
        if (to.startsWith(from + "/")) throw new FsError("EINVAL", to);
        const [fromParent, fromName] = this.parentOf(from);
        const node = fromParent.children.get(fromName);
        if (!node) throw new FsError("ENOENT", from);
        const [toParent, toName] = this.parentOf(to);
        const old = toParent.children.get(toName);
        if (old && old.type === "dir" && (node.type !== "dir" || old.children.size)) throw new FsError(node.type === "dir" ? "ENOTEMPTY" : "EISDIR", to);
        fromParent.children.delete(fromName);
        toParent.children.set(toName, node);
        fromParent.mtime = toParent.mtime = now();
        this.changed();
    }

    copy(from, to) {
        const clone = (node) => {
            if (node.type === "file") return newFile(node.data.slice(), now(), node.mode);
            const dir = newDir();
            for (const [name, child] of node.children) dir.children.set(name, clone(child));
            return dir;
        };
        const node = this.lookup(from);
        if (!node) throw new FsError("ENOENT", from);
        if (to === from || to.startsWith(from + "/")) throw new FsError("EINVAL", to);
        const [parent, name] = this.parentOf(to);
        parent.children.set(name, clone(node));
        parent.mtime = now();
        this.changed();
    }

    chmod(abs, mode) {
        const node = this.lookup(abs);
        if (!node) throw new FsError("ENOENT", abs);
        node.mode = mode;
        this.changed();
    }

    /** Give a file or folder to another user or group. Only the names are kept: nothing here is locked away from anybody. */
    chown(abs, owner, group) {
        const node = this.lookup(abs);
        if (!node) throw new FsError("ENOENT", abs);
        if (owner !== undefined) { if (owner === "kali") delete node.owner; else node.owner = owner; }
        if (group !== undefined) { if (group === "kali") delete node.group; else node.group = group; }
        this.changed();
    }

    touch(abs) {
        const node = this.lookup(abs);
        if (node) { node.mtime = now(); this.changed(); } else this.writeFile(abs, new Uint8Array(0));
    }

    /** Every path below a folder, parents first. */
    *walk(abs) {
        const node = this.lookup(abs);
        if (!node) throw new FsError("ENOENT", abs);
        yield [abs, node];
        if (node.type === "dir") {
            for (const name of this.readdir(abs)) yield* this.walk(abs === "/" ? "/" + name : abs + "/" + name);
        }
    }

    totalBytes() {
        let total = 0;
        for (const [, node] of this.walk("/")) if (node.type === "file") total += node.data.length;
        return total;
    }

    /** A plain copy that the browser can store. */
    snapshot() {
        const dirs = [], files = [];
        for (const [path, node] of this.walk("/")) {
            if (path === "/") continue;
            /* owner and group are written only when they are not kali, so older copies stay readable */
            const who = node.owner || node.group ? [node.owner || "kali", node.group || "kali"] : [];
            if (node.type === "dir") dirs.push(who.length ? [path, node.mtime, node.mode, ...who] : [path, node.mtime]);
            else files.push([path, node.data, node.mtime, node.mode, ...who]);
        }
        return { version: 1, dirs, files };
    }

    restore(saved) {
        this.root = newDir();
        const quiet = this.onChange;
        this.onChange = null;
        try {
            for (const [path, mtime, mode, owner, group] of saved.dirs) {
                this.mkdir(path, { parents: true });
                const node = this.lookup(path);
                node.mtime = mtime;
                if (owner !== undefined) { node.mode = mode; this.chown(path, owner, group); }
            }
            for (const [path, data, mtime, mode, owner, group] of saved.files) {
                this.mkdir(VFS.split(path)[0], { parents: true });
                this.writeFile(path, data instanceof Uint8Array ? data : new Uint8Array(data), { mode });
                this.lookup(path).mtime = mtime;
                if (owner !== undefined) this.chown(path, owner, group);
            }
        } finally { this.onChange = quiet; }
    }
}
