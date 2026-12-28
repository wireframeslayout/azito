import type { ChatCommand } from '../chat-commands/ChatCommand';
import type { InputCatalogOverlay } from '../agents/InputCatalog';

export function overlaysFromChatCommands(commands: readonly ChatCommand[]): InputCatalogOverlay[] {
  return commands.map((command) => ({
    name: command.name,
    description: command.description,
    ...(command.options
      ? {
          options: command.options.map((option) => ({
            value: option.value,
            label: option.label,
            ...(option.description !== undefined ? { description: option.description } : {}),
          })),
        }
      : {}),
  }));
}
