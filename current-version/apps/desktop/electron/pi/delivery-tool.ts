import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export type DeliveryItem = { path: string; label?: string };
export type DeclareDelivery = (items: DeliveryItem[]) => number;

export function deliveryTool(declare: DeclareDelivery) {
  return (pi: ExtensionAPI) => pi.registerTool({
    name: 'deliver_artifacts', label: '登记本轮交付',
    description: 'Register only final files the user asked to receive. Give relative paths beneath this conversation handoff directory, normally outputs/. Do not register temporary, audit, cache or helper files unless explicitly requested. This tool does not create, read or transmit file contents.',
    parameters: Type.Object({ files: Type.Array(Type.Object({ path: Type.String({ minLength: 1, maxLength: 512 }), label: Type.Optional(Type.String({ maxLength: 80 })) }), { minItems: 1, maxItems: 20 }) }),
    async execute(_id, params) {
      const count = declare(params.files);
      return { content: [{ type: 'text', text: `Registered ${count} final deliverable(s).` }], details: { count } };
    },
  });
}
