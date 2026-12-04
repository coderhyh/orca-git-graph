/* Workspace id helpers.
 *
 * `workspace.list` does not return workspaces of remote runtimes (e.g. WSL) to a worker on the Windows
 * host, while `workspace.readContext` still names the focused one with an id of the form
 * `<repoId>::<absolute path>`. Parsing that id lets the plugin find the repository of such workspaces.
 */

const WORKSPACE_ID_SEPARATOR = '::';
const ABSOLUTE_PATH_REGEX = /^(\/|[A-Za-z]:[\\/])/;

/**
 * Extract the absolute workspace path from a workspace id, or NULL when the id carries none.
 */
export function pathFromWorkspaceId(workspaceId: string): string | null {
	const index = workspaceId.indexOf(WORKSPACE_ID_SEPARATOR);
	if (index < 0) return null;
	const candidate = workspaceId.substring(index + WORKSPACE_ID_SEPARATOR.length);
	return ABSOLUTE_PATH_REGEX.test(candidate) ? candidate : null;
}
