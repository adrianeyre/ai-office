// The commands a workflow's `run` gives its shell, as far as telling which
// programs it runs needs (Releases PRD, FR-387): a program named in a
// comment, in a here-document or in what `echo` prints is not run. It is
// no shell: what it cannot tell, such as a name kept in a variable, it
// does not guess.

/** `<<EOF` … `EOF`, whose lines are text and not commands. */
const hereDocument =
  /<<-?[ \t]*(["']?)(\w+)\1([^\n]*)\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g;

/** Words that come before a command without being it. */
const prefixes = new Set([
  "!",
  "command",
  "do",
  "elif",
  "else",
  "env",
  "exec",
  "if",
  "sudo",
  "then",
  "time",
  "until",
  "while",
]);
const assignment = /^[A-Za-z_]\w*\+?=/;

/** Each command in `script`: its words, without quotes. */
export function shellCommands(script: string): string[][] {
  const text = script
    .replaceAll("\r\n", "\n")
    // An expression is filled in before the shell sees it.
    .replaceAll(/\$\{\{[\s\S]*?\}\}/g, "_")
    .replaceAll(/\\\n/g, " ")
    .replaceAll(hereDocument, "$3\n");
  const commands: string[][] = [];
  let words: string[] = [];
  let word: string | undefined;
  const endWord = (): void => {
    if (word !== undefined) {
      words.push(word);
      word = undefined;
    }
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) {
      commands.push(words);
      words = [];
    }
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === "'") {
      const end = text.indexOf("'", index + 1);
      const to = end === -1 ? text.length : end;
      word = (word ?? "") + text.slice(index + 1, to);
      index = to;
    } else if (char === '"') {
      word ??= "";
      for (index += 1; index < text.length; index += 1) {
        const inside = text.charAt(index);
        if (inside === '"') {
          break;
        }
        if (inside === "\\") {
          index += 1;
          word += text.charAt(index);
        } else if (inside === "$" && text.charAt(index + 1) === "(") {
          // `"$(gh release create …)"` runs what is inside.
          const end = closing(text, index + 1);
          commands.push(...shellCommands(text.slice(index + 2, end)));
          index = end;
        } else {
          word += inside;
        }
      }
    } else if (char === "\\") {
      index += 1;
      word = (word ?? "") + text.charAt(index);
    } else if (char === "#" && word === undefined) {
      const end = text.indexOf("\n", index);
      index = (end === -1 ? text.length : end) - 1;
    } else if (/[\n;|&(){}`]/.test(char)) {
      endCommand();
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word = (word ?? "") + char;
    }
  }
  endCommand();
  return commands.flatMap((command) => {
    const start = command.findIndex(
      (each) => !prefixes.has(each) && !assignment.test(each),
    );
    return start === -1 ? [] : [command.slice(start)];
  });
}

/** Where the parenthesis opened at `open` closes. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return text.length;
}
