# tree-sitter-al.wasm

The AL grammar for tree-sitter, built as WebAssembly: `tree-sitter-al.wasm` from the npm package
`@sshadows/tree-sitter-al` 5.4.0 (MIT, see LICENSE), unchanged. sha256
`644426540911ef46dab06ff7c3d7927b1544e0a2f18b5b2b47c9d7d86f669171`.

It is kept here rather than depended on because that package's install script compiles a native binding, which
asbuilt never loads and which fails where no C toolchain is installed. To update it, take the file from a newer
version of the package and change the version and hash above.
