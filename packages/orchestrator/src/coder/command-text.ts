/** A command in a prompt, inline or as a block. */
export const command = (text: string): string => {
  const trimmed = text.trim();
  return trimmed.includes("\n")
    ? `\n\n\`\`\`sh\n${trimmed}\n\`\`\``
    : ` \`${trimmed}\``;
};
