import { Type } from "@mariozechner/pi-ai";
import { defineTool, type ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { getBrowserAndContext, openBackgroundPage } from './lib/browser';

const SEARCH_ENGINES: Record<string, { url: string; domain: string; forbiddenDomains?: string[] }> = {
	google: {
		url: 'https://www.google.com/search?q=',
		domain: 'google',
		forbiddenDomains: ['youtube.com', 'youtu.be', 'reddit.com', 'researchgate.com', 'linkedin.com'],
	},
	// Brave is a jerk and is gone: its SERP carries no destination URL at all (organic links
	// are opaque /go/v1#<token> redirects resolved only by a client-side hop), so every
	// result costs an extra navigation, and after a handful of those hops Brave stops
	// answering and pushes the query into its chat instead. Google covers the same ground
	// in one request.
	// Startpage, Mojeek, SearXNG and Yandex are no use from here either: they answer with a
	// CAPTCHA or 403. Bing is the only other index that survives, and it answers in ~1.3s.
	bing: {
		url: 'https://www.bing.com/search?q=',
		domain: 'bing.com',
		forbiddenDomains: ['youtube.com', 'youtu.be', 'reddit.com'],
	},
};

const webSearchTool = defineTool({
	name: "web_search",
	label: "Web Search",
	description: "Search the web using a specified search engine. When running several searches at the same time, spread them across the engines ('google', 'bing'): repeated concurrent queries to one engine get flagged as a bot and end in a CAPTCHA",
	parameters: Type.Object({
		query: Type.String({ description: "The search query" }),
		engine: Type.String({ description: "The search engine to use (e.g., 'google', 'bing')" }),
		maxResults: Type.Number({ description: "Maximum number of results to return", default: 5 }),
	}),

	async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
		let page;
		try {
			if (!params.query) {
				return { content: [{ type: "text", text: "Please provide a 'query' for searching." }] };
			}

			if (!params.engine || !SEARCH_ENGINES[params.engine]) {
				return { content: [{ type: "text", text: `Please specify a valid engine. Available: ${Object.keys(SEARCH_ENGINES).join(', ')}` }] };
			}

			const { context } = await getBrowserAndContext();
			const config = SEARCH_ENGINES[params.engine];

			page = await openBackgroundPage(context);
			page.on('dialog', dialog => { dialog.dismiss().catch(() => {}); }); // dismiss rejects with "No dialog is showing" if the browser already closed the dialog (CDP race) — harmless

			const searchUrl = `${config.url}${encodeURIComponent(params.query)}`;
			await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });

			const maxResults = params.maxResults ?? 5;

			const text = await page.evaluate(({ domain, forbiddenDomains, maxResults }) => {
				function getDepth(el) {
					let depth = 0;
					while (el.parentElement) { depth++; el = el.parentElement; }
					return depth;
				}

				const allLinks = Array.from(document.querySelectorAll('a'))
					.filter(l => l.href && l.href.startsWith('http'));

				if (allLinks.length < 10) return "CAPTCHA detected, use another search engine";

				const filteredLinks = allLinks.filter(l => {
					const isInternal = l.href.includes(domain);
					const isForbidden = forbiddenDomains?.some(d => l.href.includes(d));
					return !isInternal && !isForbidden;
				});

				const depthCounts = {};
				filteredLinks.forEach(l => { const d = getDepth(l); depthCounts[d] = (depthCounts[d] || 0) + 1; });
				const linkDepth = Object.keys(depthCounts).reduce((a, b) =>
					depthCounts[Number(a)] > depthCounts[Number(b)] ? a : b, null);

				let resultLinks = filteredLinks.filter(l => getDepth(l) === Number(linkDepth));
				if (resultLinks.length < 1) return "No results";

				const linkSet = new Set(resultLinks);

			const noisePatterns = [
				/\d+\s+posts/i, /YouTube ·/i, /reddit/i, /researchgate/i, /linkedin/i,
				/people also ask/i, /what are the trends/i, /discussions and forums/i, /video on some of the top/i,
				/reactions ·.*ago/i, /\d+\s+reactions/i
			];

				// The text of a result is the innerText of its own block: the largest ancestor
				// that still holds no other result link. Collecting text in flat DOM order
				// instead pairs link N with the block of link N+1, since a parent element is
				// visited before its own child link.
				function resultBlock(link) {
					// Without the cap the climb reaches the whole answer card of Google.
					const MAX_BLOCK_TEXT = 1200;
					let block = link;
					while (block.parentElement
						&& block.parentElement.innerText.length <= MAX_BLOCK_TEXT
						&& Array.from(block.parentElement.querySelectorAll('a')).filter(a => linkSet.has(a)).length === 1) {
						block = block.parentElement;
					}
					return block.innerText;
				}

				// Bing puts the title anchor and the snippet anchor of one result on the same DOM
				// depth, so the same URL comes through twice with different text: keep the longer.
				const byUrl = new Map<string, string>();
				for (const link of resultLinks) {
					const blockText = resultBlock(link)
						.replace(/\s+/g, ' ')
						.replace(/\s*Translate this result\s*/gi, ' ')
						.replace(/(...)?\s*Read more$/i, '')
						.trim();

					if (!blockText) continue;
					if (noisePatterns.some(p => p.test(link.href)) || noisePatterns.some(p => p.test(blockText))) continue;

					const held = byUrl.get(link.href);
					if (held === undefined || blockText.length > held.length) byUrl.set(link.href, blockText);
				}

				let result = "";
				let index = 1;
				for (const [url, blockText] of byUrl) {
					if (index > maxResults) break;
					result += `## ${index}. ${url}\n${blockText}\n\n`;
					index += 1;
				}

				const finalResult = result.trim();
				return finalResult || "No results";
			}, { ...config, maxResults });

			const engineName = params.engine.charAt(0).toUpperCase() + params.engine.slice(1);
			const header = `### ${engineName} search: "${params.query}"\n\n`;

			return {
				content: [{
					type: "text",
					text: `${header}${text}`
				}]
			};
		} catch (error: any) {
			return { content: [{ type: "text", text: `Error: ${error.message}` }] };
		} finally {
			if (page) {
				await page.close();
			}
		}
	},
});

export default function (pi: ExtensionAPI) {
	pi.registerTool(webSearchTool);
}
