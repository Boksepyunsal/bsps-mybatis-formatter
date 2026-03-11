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
                for (const child of element.elements) {
                    if (child.type === 'text' || child.type === 'cdata') {
                        const sql = (child.text || child.cdata) as string;

                        if (typeof sql === 'string' && sql.trim()) {
                            try {
                                const sqlIndent = indent + config.indent;
                                const formattedSql = this.formatSql(sql, sqlIndent, config);
                                const content = '\n' + formattedSql + '\n' + indent;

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
        let formatted = format(sql, {
            language: this.detectLanguage(sql),
            keywordCase: config.keywordCase,
            paramTypes: { custom: [{ regex: `#\\{[^}]+\\}` }, { regex: `\\$\\{[^}]+\\}` }] },
        });

        if (config.commaPosition === 'before') {
            // Move trailing commas to the front of the next line: "a,\n  b" → "a\n  , b"
            formatted = formatted.replace(/,\n(\s*)/g, '\n$1, ');
        }

        return formatted.trim().split('\n')
            .map((line: string) => sqlIndent + line)
            .join('\n');
    }

    private detectLanguage(sql: string): SqlLanguage {
        if (sql.match(/\b(plsql|begin|declare|end)\b/i)) {
            return 'plsql';
        }
        return 'sql';
    }
}

// This method is called when your extension is deactivated
export function deactivate() { }
