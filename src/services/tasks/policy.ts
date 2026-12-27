import { createModel, exportProject, importProject, projectTools } from './creatorTools.js'

export const defaultAgentTools = {
  search: true,
  web: true,
  github: true,
  attachment: true,
  table: true,
  output: true,
  code: true,
  model3d: true,
  review: true,
  phone: false,
  phoneAssist: false,
}

export type AgentTool = keyof typeof defaultAgentTools
export type AgentToolPolicy = Record<AgentTool, boolean>

const ordered: AgentTool[] = [
  'search',
  'web',
  'github',
  'attachment',
  'table',
  'output',
  'code',
  'model3d',
  'review',
  'phone',
  'phoneAssist',
]

export const agentToolMask = (policy: AgentToolPolicy) =>
  ordered.reduce((mask, name, index) => mask + (policy[name] ? 1 << index : 0), 0)

export const agentToolAllowed = (policy: AgentToolPolicy, name: string) => {
  if (name === 'search_images' || name === 'inspect_search_images') { return policy.search }
  if (name === 'create_illustrated_file') { return policy.search && policy.output }
  if (name === 'assist_phone') { return policy.phoneAssist }
  if (name === 'phone_action') { return policy.phone }
  if (name === 'export_animation') { return policy.output && policy.code }
  if (name === 'inspect_visual') { return policy.web || (policy.code && policy.output) }
  if (name === 'create_office_report') {
    return policy.output && policy.table && policy.attachment
  }
  if (name === createModel.name) {
    return policy.model3d && policy.output
  }
  if (projectTools.some((tool) => tool.name === name)) {
    return (
      policy.code &&
      (name !== importProject.name || policy.attachment) &&
      (name !== exportProject.name || policy.output)
    )
  }
  if (name.startsWith('browser_') || name === 'read_web_page') {
    return policy.web
  }
  if (name === 'browse_github_repository') {
    return policy.github
  }
  if (name === 'read_selected_attachment' || name === 'list_task_files') {
    return policy.attachment
  }
  if (name === 'calculate' || name === 'analyze_table') {
    return policy.table && (name === 'calculate' || policy.attachment)
  }
  if (name.startsWith('create_')) {
    return policy.output
  }
  return true
}
