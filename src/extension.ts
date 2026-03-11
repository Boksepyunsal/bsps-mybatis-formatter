import * as vscode from 'vscode';
import { format, SqlLanguage } from 'sql-formatter';
import * as xmljs from 'xml-js';

// This method is called when your extension is activated
export function activate(context: vscode.ExtensionContext) {

    console.log('Congratulations, your extension "mybatis-formatter" is now active!');

    const formatter = new MyBatisFormatter();

    // Register the formatting provider
    const disposable = vscode.languages.registerDocumentFormattingEditProvider('xml', {
        provideDocumentFormattingEdits(document: vscode.TextDocument): vscode.TextEdit[] {
            return formatter.format(document);
        }
    });

    context.subscriptions.push(disposable);
}

interface FormatterConfig {
    indent: string;
    commaPosition: 'after' | 'before';
    keywordCase: 'upper' | 'lower' | 'preserve';
}

class MyBatisFormatter {
    // Tags that can contain SQL content directly
    private readonly SQL_CONTAINER_TAGS = ['select', 'insert', 'update', 'delete', 'sql',
        'if', 'where', 'foreach', 'choose', 'when', 'otherwise',
        'bind', 'set', 'trim', 'include'];

    public format(document: vscode.TextDocument): vscode.TextEdit[] {
        const fullRange = new vscode.Range(
            document.positionAt(0),
            document.positionAt(document.getText().length)
        );

        try {
            const unformattedXml = document.getText();
            const formattedXml = this.formatXml(unformattedXml);

            return [vscode.TextEdit.replace(fullRange, formattedXml)];
        } catch (e: any) {
            console.error(e);
            const message = e.message?.includes('char') ? `XML Parsing Error: ${e.message}` : 'Failed to format MyBatis XML.';
            vscode.window.showErrorMessage(message);
            return [];
        }
    }

    private getConfig(): FormatterConfig {
        const config = vscode.workspace.getConfiguration('mybatis-formatter');
        return {
            indent: config.get<string>('indentation', '    '),
            commaPosition: config.get<'after' | 'before'>('commaPosition', 'after'),
            keywordCase: config.get<'upper' | 'lower' | 'preserve'>('keywordCase', 'upper'),
        };
    }

    private formatXml(xml: string): string {
        const config = this.getConfig();

        const jsObject = xmljs.xml2js(xml, { compact: false, cdataKey: 'cdata', textKey: 'text' });

        if (jsObject.elements) {
            this.traverseAndFormat(jsObject.elements, '', config);
        }

        const options: xmljs.Options.JS2XML = {
            compact: false,
            spaces: config.indent,
            cdataKey: 'cdata',
            textKey: 'text',
        };

        return xmljs.js2xml(jsObject, options);
    }

    private traverseAndFormat(elements: xmljs.Element[], indent: string, config: FormatterConfig) {
        if (!elements) {
            return;
        }

        for (const element of elements) {
            if (element.type !== 'element') {
                continue;
            }

            const isSqlContentTag = this.SQL_CONTAINER_TAGS.includes(element.name || '');

            if (isSqlContentTag && element.elements) {
                // Whether this element has any element-type children (mixed content)
                const hasMixedContent = element.elements.some(c => c.type === 'element');

                for (let i = 0; i < element.elements.length; i++) {
                    const child = element.elements[i];
                    if (child.type === 'text' || child.type === 'cdata') {
                        const sql = (child.text || child.cdata) as string;

                        // Whitespace-only node in mixed content: clear it so xml-js doesn't
                        // keep prepending its own indent on every format pass (causing accumulation)
                        if (typeof sql === 'string' && !sql.trim() && hasMixedContent) {
                            if (child.type === 'text') { child.text = ''; }
                            else { child.cdata = ''; }
                            continue;
                        }

                        if (typeof sql === 'string' && sql.trim()) {
                            try {
                                const sqlIndent = indent + config.indent;
                                const formattedSql = this.formatSql(sql, sqlIndent, config);

                                // Determine trailing newline strategy:
                                // - Text followed by a sibling element: no trailing (xml-js handles
                                //   the newline+indent before the next element itself).
                                // - Last text in mixed content (element siblings exist earlier):
                                //   no trailing (xml-js adds newline+indent before the closing tag).
                                // - Last text in pure-text element: add trailing newline+indent so
                                //   the closing tag lands on its own properly indented line.
                                const hasFollowingElement = element.elements.slice(i + 1).some(s => s.type === 'element');
                                const trailing = (hasFollowingElement || hasMixedContent) ? '' : '\n' + indent;
                                const content = '\n' + formattedSql + trailing;

                                if (child.type === 'text') {
                                    child.text = content;
                                } else {
                                    child.cdata = content;
                                }
                            } catch (e) {
                                console.warn(`Could not format SQL in <${element.name}> tag. SQL will be left as is.`, e);
                            }
                        }
                    }
                }
            }

            if (element.elements) {
                this.traverseAndFormat(element.elements, indent + config.indent, config);
            }
        }
    }

    private formatSql(sql: string, sqlIndent: string, config: FormatterConfig): string {
        // Strip each line's own indentation and collapse blank lines before formatting.
        // This prevents previously-applied indent from doubling on each pass.
        const normalizedSql = sql.trim().split('\n').map(l => l.trim()).filter(l => l).join('\n');

        let formatted: string;
        try {
            formatted = format(normalizedSql, {
                language: this.detectLanguage(normalizedSql),
                keywordCase: config.keywordCase,
                paramTypes: { custom: [{ regex: `#\\{[^}]+\\}` }, { regex: `\\$\\{[^}]+\\}` }] },
            });

            // sql-formatter splits "INSERT INTO\n  table" — rejoin to keep table name on same line
            formatted = formatted.replace(/\bINSERT INTO\n\s*/gi, 'INSERT INTO ');

            if (config.commaPosition === 'before') {
                // Move trailing commas to the front of the next line: "a,\n  b" → "a\n  , b"
                formatted = formatted.replace(/,\n(\s*)/g, '\n$1, ');
            }

            // Collapse any blank lines introduced by sql-formatter
            formatted = formatted.replace(/\n[ \t]*\n/g, '\n');
        } catch {
            // sql-formatter cannot parse incomplete SQL fragments (e.g. standalone '(' or ')')
            // Fall back to the already-normalized content without formatting
            formatted = normalizedSql;
        }

        return formatted.trim().split('\n')
            .map((line: string) => sqlIndent + line)
            .join('\n');
    }

    private detectLanguage(sql: string): SqlLanguage {
        if (sql.match(/\b(plsql|begin|declare|end)\b/i)) {
            return 'plsql';
        }
        // PostgreSQL-specific syntax: :: casting, $1 params, RETURNING, etc.
        if (sql.match(/::[a-zA-Z]|RETURNING\b|\$\d+/i)) {
            return 'postgresql';
        }
        return 'sql';
    }
}

// This method is called when your extension is deactivated
export function deactivate() { }
