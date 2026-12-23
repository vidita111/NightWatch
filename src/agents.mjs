import { AgentWorkflowRunner, EchoModelProvider, OmegaRuntime, ProviderRegistry, agentStep, createProviderFromModel, defineWorkflow, inputStep, outputStep } from '@future-agi/omega-core';

export function createNightWatchWorkflow(modelId = 'echo') {
  const healthAgent = {
    id: 'health-analyst',
    name: 'Repository Health Analyst',
    instructions: 'Analyze the supplied repository evidence. Identify risks and explain their impact. Only use facts present in the evidence.',
    model: modelId,
    tools: []
  };
  const reportAgent = {
    id: 'maintenance-reporter',
    name: 'Prioritized Maintenance Reporter',
    instructions: 'Turn the health analysis and evidence into a concise Markdown maintenance report. Prioritize urgent failures first; cite issue numbers, workflow names, and dependency versions when present.',
    model: modelId,
    tools: []
  };
  const workflow = defineWorkflow({
    id: 'nightwatch-maintenance-cycle',
    name: 'NightWatch maintenance cycle',
    steps: [
      inputStep(),
      agentStep('health', healthAgent, { input: 'Analyze this GitHub repository evidence:\n{{input.evidence}}' }),
      agentStep('report', reportAgent, { input: 'Evidence: {{input.evidence}}\nHealth analysis: {{nodes.health.content}}' }),
      outputStep('final', { inputFrom: 'nodes.report.content' })
    ]
  }).workflow;
  return { workflow, agents: [healthAgent, reportAgent] };
}

export function createRunner({ modelId = 'echo', onEvent }) {
  const provider = modelId === 'echo' ? new EchoModelProvider() : createProviderFromModel(modelId);
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(provider) });
  const { workflow, agents } = createNightWatchWorkflow(modelId);
  return { runner: new AgentWorkflowRunner({ runtime, agents, onEvent }), workflow };
}

export function extractReport(run) {
  const candidates = [run?.output, run?.result, run?.state?.output];
  const reportStep = run?.steps?.find?.(step => step.id === 'report');
  candidates.push(reportStep?.output?.content, reportStep?.output, reportStep?.content);
  const text = candidates.find(value => typeof value === 'string' && value.trim());
  return text || '## Maintenance findings\n\nThe report agent did not return report text. See the evidence logged for this cycle.';
}
