import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { escapeJsonForHtmlScriptTag } from './htmlEscaping';

export class TemplateUtils {
    public static escapeJsonForHtmlScriptTag(json: string): string {
        return escapeJsonForHtmlScriptTag(json);
    }

    public static async loadTemplate(
        context: vscode.ExtensionContext,
        templateName: string,
        variables: { [key: string]: string },
        webview?: vscode.Webview
    ): Promise<string> {
        const templatePath = path.join(context.extensionPath, 'src', 'templates', templateName);

        try {
            let template = await fs.promises.readFile(templatePath, 'utf8');

            template = await this.inlineExternalFiles(context, templatePath, template, webview);

            for (const [key, value] of Object.entries(variables)) {
                const placeholder = `{{${key}}}`;
                const safeValue = value === null || value === undefined ? '' : String(value);
                // Use split/join to avoid `$` replacement semantics in String.replace.
                template = template.split(placeholder).join(safeValue);
            }

            template = this.injectVsCodeApiShim(template);

            return template;
        } catch (error) {
            console.error(`Error loading template ${templateName}:`, error);
            throw new Error(`Failed to load template: ${templateName}`);
        }
    }

    private static readonly OMNI_VSCODE_MEMOIZE_SCRIPT = `<script>
(function () {
    if (typeof window === 'undefined') return;
    if (window.__omniVsCode__ || typeof acquireVsCodeApi !== 'function') return;
    try {
        var api = acquireVsCodeApi();
        window.__omniVsCode__ = api;
        try {
            Object.defineProperty(window, 'acquireVsCodeApi', {
                configurable: true,
                writable: true,
                value: function () { return api; }
            });
        } catch (e) {
            window.acquireVsCodeApi = function () { return api; };
        }
    } catch (e) {
        // acquireVsCodeApi may have already been called by another script.
    }
})();
</script>`;

    private static injectVsCodeApiShim(html: string): string {
        const firstScriptMatch = /<script\b/.exec(html);
        if (firstScriptMatch && firstScriptMatch.index !== undefined) {
            return html.slice(0, firstScriptMatch.index) + this.OMNI_VSCODE_MEMOIZE_SCRIPT + '\n' + html.slice(firstScriptMatch.index);
        }
        if (html.includes('</body>')) {
            return html.replace('</body>', `${this.OMNI_VSCODE_MEMOIZE_SCRIPT}\n</body>`);
        }
        return html + this.OMNI_VSCODE_MEMOIZE_SCRIPT;
    }

    private static async inlineExternalFiles(
        context: vscode.ExtensionContext,
        templatePath: string,
        html: string,
        webview?: vscode.Webview
    ): Promise<string> {
        const templateDir = path.dirname(templatePath);
        
        const cssMatch = html.match(/<link[^>]*href="([^"]*\.css)"[^>]*>/g);
        if (cssMatch) {
            for (const linkTag of cssMatch) {
                const hrefMatch = linkTag.match(/href="([^"]*\.css)"/);
                if (hrefMatch) {
                    const cssRelativePath = hrefMatch[1];
                    const cssPath = path.join(templateDir, cssRelativePath);
                    
                    try {
                        const cssContent = await fs.promises.readFile(cssPath, 'utf8');
                        const styleTag = `<style>\n${cssContent}\n</style>`;
                        html = html.replace(linkTag, () => styleTag);
                    } catch (error) {
                        console.error(`Failed to inline required CSS file ${cssRelativePath}:`, error);
                        throw new Error(`Required CSS asset could not be loaded: ${cssRelativePath}`);
                    }
                }
            }
        }
        
        const jsMatch = html.match(/<script[^>]*src="([^"]*\.js)"[^>]*><\/script>/g);
        if (jsMatch) {
            for (const scriptTag of jsMatch) {
                const srcMatch = scriptTag.match(/src="([^"]*\.js)"/);
                if (srcMatch) {
                    const jsRelativePath = srcMatch[1];
                    
                    if (jsRelativePath.startsWith('http://') || jsRelativePath.startsWith('https://')) {
                        continue;
                    }
                    
                    const jsPath = path.join(templateDir, jsRelativePath);
                    
                    try {
                        if (/\sdata-omni-no-inline(?:\s|=|>)/.test(scriptTag)) {
                            if (!webview) {
                                throw new Error(`Webview URI conversion is required for non-inlined script: ${jsRelativePath}`);
                            }

                            const resourceSrc = webview.asWebviewUri(vscode.Uri.file(jsPath)).toString();
                            const scriptTagWithUri = scriptTag.replace(srcMatch[0], `src="${resourceSrc}"`);
                            html = html.replace(scriptTag, () => scriptTagWithUri);
                            continue;
                        }

                        const jsContent = await fs.promises.readFile(jsPath, 'utf8');
                        const inlineScriptTag = `<script>\n${jsContent}\n</script>`;
                        html = html.replace(scriptTag, () => inlineScriptTag);
                    } catch (error) {
                        console.error(`Failed to inline required JavaScript file ${jsRelativePath}:`, error);
                        throw new Error(`Required JavaScript asset could not be loaded: ${jsRelativePath}`);
                    }
                }
            }
        }
        
        return html;
    }

    public static getWebviewOptions(context: vscode.ExtensionContext): vscode.WebviewOptions {
        return {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.file(path.join(context.extensionPath, 'media')),
                vscode.Uri.file(path.join(context.extensionPath, 'node_modules')),
                vscode.Uri.file(path.join(context.extensionPath, 'src', 'templates'))
            ]
        };
    }
}
