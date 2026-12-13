"""Parse local modules from JSON, without importing them or reading the project."""
import ast
import json
import sys

sources = json.load(sys.stdin)
edges, symbols, warnings = [], [], []
modules = {}
trees = {}
for file, text in sources.items():
    mod = file[:-3].replace("/", ".")
    modules[mod.removesuffix(".__init__")] = file
    try:
        trees[file] = ast.parse(text, file)
    except (SyntaxError, ValueError, RecursionError):
        warnings.append(file + ": invalid Python syntax")


class Visitor(ast.NodeVisitor):
    def __init__(self, file):
        self.file = file
        self.folder = file.split("/")[:-1]
        self.bindings = {}
        self.caller = None

    def resolve(self, name, level=0):
        if level:
            prefix = self.folder[:len(self.folder) - level + 1]
            return modules.get(".".join(prefix + ([name] if name else [])))
        if name in modules:
            return modules[name]
        # Handle top-level application packages in a subdirectory of a monorepo.
        for index in range(1, len(self.folder) + 1):
            found = modules.get(".".join(self.folder[:index] + [name]))
            if found:
                return found
        return None

    def edge(self, node, dest, kind, symbol=None):
        if dest:
            entry = {"from": self.file, "to": dest, "line": node.lineno, "kind": kind}
            if symbol:
                entry.update(symbol=symbol, caller=self.caller)
            edges.append(entry)

    def visit_ImportFrom(self, node):
        owner = self.resolve(node.module or "", node.level)
        for alias in node.names:
            child = self.resolve(".".join(filter(None, [node.module, alias.name])), node.level)
            target = child or owner
            if target:
                self.bindings[alias.asname or alias.name] = (target, None if child else alias.name)
                self.edge(node, target, "import")

    def visit_Import(self, node):
        for alias in node.names:
            target = self.resolve(alias.name)
            if target:
                self.bindings[alias.asname or alias.name] = (target, None)
                self.edge(node, target, "import")

    def definition(self, node):
        cls = isinstance(node, ast.ClassDef)
        symbols.append(dict(file=self.file, name=node.name, line=node.lineno,
                            kind="class" if cls else "function", exported=not node.name.startswith("_")))
        self.bindings[node.name] = (self.file, node.name)
        previous, caller = self.bindings, self.caller
        self.bindings = previous.copy()
        self.caller = node.name
        if not cls:
            for arg in node.args.args + node.args.posonlyargs + node.args.kwonlyargs:
                self.bindings.pop(arg.arg, None)
        self.generic_visit(node)
        self.bindings, self.caller = previous, caller

    visit_ClassDef = visit_FunctionDef = visit_AsyncFunctionDef = definition

    def reference(self, node, kind):
        owner, name = None, None
        if isinstance(node, ast.Name):
            owner, name = self.bindings.get(node.id, (None, None))
        elif isinstance(node, ast.Attribute):
            parts = [node.attr]
            expr = node.value
            while isinstance(expr, ast.Attribute):
                parts.append(expr.attr)
                expr = expr.value
            if isinstance(expr, ast.Name):
                base = ".".join([expr.id] + list(reversed(parts[1:])))
                owner, _ = self.bindings.get(base, (None, None))
                name = node.attr
        if owner and name and (owner != self.file or kind == "call"):
            self.edge(node, owner, kind, name)

    def visit_Call(self, node):
        self.reference(node.func, "call")
        self.generic_visit(node)

    def visit_Name(self, node):
        if isinstance(node.ctx, ast.Load):
            self.reference(node, "reference")
        else:
            self.bindings.pop(node.id, None)

    def visit_Attribute(self, node):
        self.reference(node, "reference")
        self.generic_visit(node)


for file, tree in trees.items():
    visitor = Visitor(file)
    for stmt in tree.body:
        if isinstance(stmt, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            visitor.bindings[stmt.name] = (file, stmt.name)
    visitor.visit(tree)

json.dump(dict(edges=edges, symbols=symbols, warnings=warnings), sys.stdout)
