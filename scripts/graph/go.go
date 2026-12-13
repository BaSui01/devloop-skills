// Reads a map of source snapshots on stdin. No filesystem imports or go list.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
)

type item = map[string]any
type project struct {
	positions      *token.FileSet
	sources        map[string][]*ast.File
	packages       map[string]*types.Package
	edges, symbols []item
	warnings       []string
}

func (p *project) Import(name string) (*types.Package, error) {
	if pkg, ok := p.packages[name]; ok {
		return pkg, nil
	}
	group := p.sources[name]
	// Use a placeholder for external modules. They must never be downloaded,
	// compiled, or discovered through the target repository's environment.
	packageName := path.Base(name)
	if len(group) > 0 {
		packageName = group[0].Name.Name
	}
	pkg := types.NewPackage(name, packageName)
	p.packages[name] = pkg
	if len(group) == 0 {
		pkg.MarkComplete()
		return pkg, nil
	}
	info := &types.Info{Uses: make(map[*ast.Ident]types.Object), Defs: make(map[*ast.Ident]types.Object)}
	conf := &types.Config{Importer: p, Error: func(error) {}}
	types.NewChecker(conf, p.positions, pkg, info).Files(group)
	for _, f := range group {
		file := p.positions.Position(f.Pos()).Filename
		for _, imp := range f.Imports {
			mod, _ := strconv.Unquote(imp.Path.Value)
			for _, part := range p.sources[mod] {
				to := p.positions.Position(part.Pos()).Filename
				if file != to && !strings.HasSuffix(to, "_test.go") {
					p.edges = append(p.edges, item{"from": file, "to": to, "kind": "import", "line": p.positions.Position(imp.Pos()).Line})
				}
			}
		}
		for _, d := range f.Decls {
			caller := ""
			if fn, ok := d.(*ast.FuncDecl); ok {
				caller = fn.Name.Name
			}
			calls := map[token.Pos]bool{}
			ast.Inspect(d, func(n ast.Node) bool {
				switch node := n.(type) {
				case *ast.CallExpr:
					var fun = node.Fun
					switch indexed := fun.(type) {
					case *ast.IndexExpr:
						fun = indexed.X
					case *ast.IndexListExpr:
						fun = indexed.X
					}
					switch callee := fun.(type) {
					case *ast.Ident:
						calls[callee.Pos()] = true
					case *ast.SelectorExpr:
						calls[callee.Sel.Pos()] = true
					}
				case *ast.Ident:
					pos := p.positions.Position(node.Pos())
					if obj := info.Defs[node]; obj != nil {
						kind := ""
						switch obj.(type) {
						case *types.Func:
							kind = "function"
						case *types.TypeName:
							kind = "type"
						case *types.Var, *types.Const:
							if obj.Parent() == pkg.Scope() {
								kind = "variable"
							}
						}
						if kind != "" {
							p.symbols = append(p.symbols, item{"file": file, "line": pos.Line, "kind": kind, "name": node.Name, "exported": node.IsExported()})
						}
					}
					obj := info.Uses[node]
					if obj == nil || !obj.Pos().IsValid() {
						return true
					}
					if _, ok := obj.(*types.PkgName); ok {
						return true
					}
					to := p.positions.Position(obj.Pos()).Filename
					kind := "reference"
					if calls[node.Pos()] {
						kind = "call"
					} else if to == file {
						return true
					}
					p.edges = append(p.edges, item{"from": file, "to": to, "kind": kind, "line": pos.Line, "symbol": node.Name, "caller": caller})
				}
				return true
			})
		}
	}
	return pkg, nil
}

func main() {
	var files map[string]string
	if json.NewDecoder(os.Stdin).Decode(&files) != nil {
		os.Exit(1)
	}
	p := project{positions: token.NewFileSet(), sources: make(map[string][]*ast.File), packages: make(map[string]*types.Package)}
	modules := map[string]string{}
	names := []string{}
	for file, data := range files {
		if path.Base(file) == "go.mod" {
			for _, line := range strings.Split(data, "\n") {
				words := strings.Fields(line)
				if len(words) >= 2 && words[0] == "module" {
					modules[path.Dir(file)] = strings.Trim(words[1], "\"")
					break
				}
			}
		} else {
			names = append(names, file)
		}
	}
	sort.Strings(names)
	for _, file := range names {
		f, err := parser.ParseFile(p.positions, file, files[file], parser.SkipObjectResolution)
		if err != nil {
			p.warnings = append(p.warnings, file+": partial Go parse")
		}
		if f == nil || f.Name == nil {
			continue
		}
		dir := path.Dir(file)
		folder := dir
		for modules[folder] == "" && folder != "." {
			folder = path.Dir(folder)
		}
		module := modules[folder]
		if module == "" {
			module = "workspace"
		}
		if folder != "." {
			dir = strings.TrimPrefix(strings.TrimPrefix(dir, folder), "/")
		}
		name := path.Join(module, dir)
		if strings.HasSuffix(f.Name.Name, "_test") {
			name += "_test"
		}
		p.sources[name] = append(p.sources[name], f)
	}
	keys := []string{}
	for name := range p.sources {
		keys = append(keys, name)
	}
	sort.Strings(keys)
	for _, name := range keys {
		p.Import(name)
	}
	json.NewEncoder(os.Stdout).Encode(item{"symbols": p.symbols, "edges": p.edges, "warnings": p.warnings})
}
