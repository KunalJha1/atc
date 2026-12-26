// Sites by the public suffix list, for the rules an agent sets for its tabs.
import { domainToASCII } from 'node:url';
import { getDomain, getPublicSuffix } from 'tldts';

const tidy = (text) => { const host = String(text || '').trim().replace(/^\.+|\.+$/g, '').toLowerCase(); return domainToASCII(host) || host; };
const list = { allowPrivateDomains: true };
/** Whether `name` is itself something others register under, such as co.uk. */
export const isPublicSuffixName = (name) => { const host = tidy(name); return Boolean(host) && !/[:[]/.test(host) && getPublicSuffix(host, list) === host && host !== 'localhost'; };
/** The site a host belongs to; one without a registered name is its own. */
export const siteOf = (name) => { const host = tidy(name); return getDomain(host, list) || host; };
