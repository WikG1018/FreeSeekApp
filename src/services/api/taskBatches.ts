import type { SearchOutput, ToolDefinition } from './searchTool.js'

type Call = { name: string; input: unknown }
export const MAX_TASK_CALLS = 96
export const MAX_SERIAL_CALLS = 24
const readTools = new Set([
  'read_web_page',
  'browse_github_repository',
  'read_selected_attachment',
  'inspect_project',
  'calculate',
])

export const readWidth = (name: string) =>
  !readTools.has(name) ? 1 : name === 'read_selected_attachment' ? 2 : 3

// Only combine consecutive independent reads. A mutation, approval or browser
// navigation is a barrier even when the next read targets another resource.
export const readBatchEnd = (calls: Call[], start: number) => {
  const name = calls[start].name
  const width = readWidth(name)
  const resources = new Set<unknown>()
  let end = start
  for (; end < Math.min(start + width, calls.length) && calls[end].name === name; end++) {
    const input = calls[end].input
    let args: Record<string, unknown>
    try {
      args = typeof input === 'string' ? JSON.parse(input) : input
    } catch {
      break
    }
    if (!args || typeof args !== 'object') {
      break
    }
    const key =
      name === 'read_selected_attachment'
        ? args.file
        : name === 'browse_github_repository'
          ? String(args.repository_url).toLowerCase()
          : name === 'inspect_project'
            ? args.path
            : (args.url ?? JSON.stringify(args))
    if (resources.has(key)) {
      break
    }
    resources.add(key)
  }
  return Math.max(start + 1, end)
}

const optional = new Set([
  'create_3d_model',
  'create_spreadsheet',
  'create_document',
  'create_office_report',
  'create_markdown',
  'create_data_file',
  'import_project',
  'run_task_review',
  'analyze_table',
  'call_mcp_tool',
  'export_animation',
  'inspect_visual',
])
export const loadToolName = 'load_task_tools'
export const withToolCatalogue = (tools: ToolDefinition[]) => {
  const deferred = tools.filter((tool) => optional.has(tool.name))
  if (deferred.length < 3) {
    return tools
  }
  return [
    ...tools.map((tool) => (optional.has(tool.name) ? { ...tool, deferred: true } : tool)),
    {
      name: loadToolName,
      description:
        'Load specialized tools before using them. Choose one or more names: ' +
        deferred.map((tool) => tool.name).join(', '),
      parameters: {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' }, maxItems: deferred.length },
        },
        required: ['names'],
        additionalProperties: false,
      },
    },
  ]
}

export const loadTaskTools = (
  tools: ToolDefinition[],
  input: Record<string, unknown>
): SearchOutput => {
  const references = tools
    .filter(
      (tool) => tool.deferred && Array.isArray(input.names) && input.names.includes(tool.name)
    )
    .map((tool) => tool.name)
  return references.length
    ? { text: 'Loaded: ' + references.join(', '), references }
    : { text: 'Choose names from the available tool catalogue.', isError: true }
}
