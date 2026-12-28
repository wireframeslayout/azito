import type { ChatCommand } from '../chat-commands/ChatCommand';
import type { InputCatalogOverlay } from '../agents/InputCatalog';

/** The text sent when an option of a definition command is chosen (`${value}` replaced by the option's value). */
export function expandCommandOutput(command: ChatCommand, value: string): string {
  const template = command.output ?? `/${command.name} \${value}`;
  return template.split('${value}').join(value);
}

export function overlaysFromChatCommands(commands: readonly ChatCommand[], userDefinedNames: ReadonlySet<string>): InputCatalogOverlay[] {
  return commands.map((command) => ({
    name: command.name,
    description: command.description,
    ...(userDefinedNames.has(command.name) ? { userDefined: true } : {}),
    ...(command.options
      ? {
          options: command.options.map((option) => ({
            value: option.value,
            label: option.label,
            ...(option.description !== undefined ? { description: option.description } : {}),
            insert: expandCommandOutput(command, option.value),
          })),
        }
      : {}),
  }));
}
