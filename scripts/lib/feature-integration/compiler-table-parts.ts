import ts from 'typescript';

const TABLE_LIBRARY = '@tanstack/react-table';
// Objects that stay the same while the table's state changes, and the calls that return them.
const TABLE_PARTS = new Set(['Cell', 'Header', 'HeaderGroup', 'Row']);
const PART_READS = new Set(['getHeaderGroups', 'getRowModel', 'getVisibleCells']);

function hasUseNoMemo(statements: readonly ts.Statement[]): boolean {
	for (const statement of statements) {
		if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) {
			return false;
		}
		if (statement.expression.text === 'use no memo') return true;
	}
	return false;
}

/** The names under which a file imports the table parts' types. */
function importedPartNames(sourceFile: ts.SourceFile): Set<string> {
	const names = new Set<string>();
	for (const statement of sourceFile.statements) {
		if (!ts.isImportDeclaration(statement)) continue;
		if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
		if (statement.moduleSpecifier.text !== TABLE_LIBRARY) continue;
		const bindings = statement.importClause?.namedBindings;
		if (!bindings || !ts.isNamedImports(bindings)) continue;
		for (const { name, propertyName } of bindings.elements) {
			if (TABLE_PARTS.has((propertyName ?? name).text)) names.add(name.text);
		}
	}
	return names;
}

function contains(node: ts.Node, matches: (candidate: ts.Node) => boolean): boolean {
	return (
		matches(node) ||
		ts.forEachChild(node, (child) => contains(child, matches) || undefined) === true
	);
}

/**
 * Components that draw a table's headings, rows or cells and leave React Compiler on.
 *
 * TanStack Table returns the same objects for them after a sort or a selection. Compiled code takes
 * that for "nothing changed" and keeps the old picture: "Select all" stayed empty and a sorted
 * heading showed no arrow. Such a component starts with `'use no memo'`.
 *
 * @param sourceFile - The parsed file
 * @returns The names of the components without the directive
 */
function findCompiledTableParts(sourceFile: ts.SourceFile): string[] {
	if (hasUseNoMemo(sourceFile.statements)) return [];
	const parts = importedPartNames(sourceFile);
	const takesPart = (node: ts.Node): boolean =>
		ts.isTypeReferenceNode(node) && parts.has(node.typeName.getText(sourceFile));
	const readsPart = (node: ts.Node): boolean =>
		ts.isCallExpression(node) &&
		ts.isPropertyAccessExpression(node.expression) &&
		PART_READS.has(node.expression.name.text);

	return sourceFile.statements
		.filter(ts.isFunctionDeclaration)
		.filter(({ body, name }) => body && name && /^[A-Z]/.test(name.text))
		.filter(({ body }) => !hasUseNoMemo(body?.statements ?? []))
		.filter(
			({ body, parameters }) =>
				parameters.some((parameter) => contains(parameter, takesPart)) ||
				(body !== undefined && contains(body, readsPart)),
		)
		.map(({ name }) => name?.text ?? '');
}

export { findCompiledTableParts, hasUseNoMemo };
