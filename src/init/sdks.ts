import { idOf, purlParts } from "./names.ts";

/**
 * The client libraries of outside services that `init` draws as externals, by package URL (without a version). A
 * package matches by its whole name, or by a prefix ending in `-`, `/` or `.`. `id` is the external's id; an `each`
 * entry gives every package its own, `id` followed by what comes after the prefix (`@aws-sdk/client-s3` is `aws-s3`).
 *
 * Datastore clients (databases, storage, queues, service buses) are not here: they are datastores, not externals.
 */
type Sdk = { match: string; id: string; each?: true };

const NPM = "pkg:npm/";
const PYPI = "pkg:pypi/";

const SDKS: readonly Sdk[] = [
  // Payments
  { match: `${NPM}stripe`, id: "stripe" },
  { match: `${PYPI}stripe`, id: "stripe" },
  { match: `${NPM}@stripe/`, id: "stripe" },
  { match: `${NPM}@paypal/`, id: "paypal" },
  { match: `${NPM}paypal-rest-sdk`, id: "paypal" },
  { match: `${PYPI}paypalrestsdk`, id: "paypal" },
  { match: `${NPM}braintree`, id: "braintree" },
  { match: `${PYPI}braintree`, id: "braintree" },
  { match: `${NPM}square`, id: "square" },
  { match: `${PYPI}squareup`, id: "square" },
  { match: `${NPM}@adyen/`, id: "adyen" },
  { match: `${NPM}adyen-api-library`, id: "adyen" },
  { match: `${PYPI}adyen`, id: "adyen" },
  { match: `${NPM}@paddle/`, id: "paddle" },
  { match: `${NPM}@lemonsqueezy/`, id: "lemon-squeezy" },
  { match: `${NPM}razorpay`, id: "razorpay" },
  { match: `${PYPI}razorpay`, id: "razorpay" },
  { match: `${NPM}mollie-api-node`, id: "mollie" },
  { match: `${NPM}@mollie/`, id: "mollie" },
  { match: `${PYPI}mollie-api-python`, id: "mollie" },
  // Mail, SMS and chat
  { match: `${NPM}@sendgrid/`, id: "sendgrid" },
  { match: `${PYPI}sendgrid`, id: "sendgrid" },
  { match: `${NPM}twilio`, id: "twilio" },
  { match: `${PYPI}twilio`, id: "twilio" },
  { match: `${NPM}resend`, id: "resend" },
  { match: `${PYPI}resend`, id: "resend" },
  { match: `${NPM}postmark`, id: "postmark" },
  { match: `${PYPI}postmarker`, id: "postmark" },
  { match: `${NPM}mailgun.js`, id: "mailgun" },
  { match: `${NPM}mailgun-js`, id: "mailgun" },
  { match: `${PYPI}mailgun`, id: "mailgun" },
  { match: `${NPM}@mailchimp/`, id: "mailchimp" },
  { match: `${PYPI}mailchimp-marketing`, id: "mailchimp" },
  { match: `${NPM}nodemailer-mailgun-transport`, id: "mailgun" },
  { match: `${NPM}@slack/`, id: "slack" },
  { match: `${PYPI}slack-sdk`, id: "slack" },
  { match: `${NPM}discord.js`, id: "discord" },
  { match: `${NPM}@vonage/`, id: "vonage" },
  { match: `${NPM}messagebird`, id: "messagebird" },
  { match: `${NPM}africastalking`, id: "africas-talking" },
  { match: `${PYPI}africastalking`, id: "africas-talking" },
  // AI
  { match: `${NPM}openai`, id: "openai" },
  { match: `${PYPI}openai`, id: "openai" },
  { match: `${NPM}@anthropic-ai/`, id: "anthropic" },
  { match: `${PYPI}anthropic`, id: "anthropic" },
  { match: `${NPM}@google/generative-ai`, id: "google-ai" },
  { match: `${NPM}@google/genai`, id: "google-ai" },
  { match: `${PYPI}google-generativeai`, id: "google-ai" },
  { match: `${PYPI}google-genai`, id: "google-ai" },
  { match: `${NPM}@mistralai/`, id: "mistral" },
  { match: `${PYPI}mistralai`, id: "mistral" },
  { match: `${NPM}cohere-ai`, id: "cohere" },
  { match: `${PYPI}cohere`, id: "cohere" },
  { match: `${NPM}@pinecone-database/`, id: "pinecone" },
  { match: `${PYPI}pinecone`, id: "pinecone" },
  { match: `${PYPI}pinecone-client`, id: "pinecone" },
  { match: `${NPM}replicate`, id: "replicate" },
  { match: `${PYPI}replicate`, id: "replicate" },
  { match: `${NPM}groq-sdk`, id: "groq" },
  { match: `${PYPI}groq`, id: "groq" },
  { match: `${NPM}@huggingface/`, id: "hugging-face" },
  { match: `${PYPI}huggingface-hub`, id: "hugging-face" },
  { match: `${NPM}@elevenlabs/`, id: "elevenlabs" },
  { match: `${NPM}@deepgram/`, id: "deepgram" },
  { match: `${PYPI}deepgram-sdk`, id: "deepgram" },
  { match: `${NPM}assemblyai`, id: "assemblyai" },
  { match: `${PYPI}assemblyai`, id: "assemblyai" },
  // Auth
  { match: `${NPM}@auth0/`, id: "auth0" },
  { match: `${NPM}auth0`, id: "auth0" },
  { match: `${PYPI}auth0-python`, id: "auth0" },
  { match: `${NPM}@clerk/`, id: "clerk" },
  { match: `${PYPI}clerk-backend-api`, id: "clerk" },
  { match: `${NPM}@okta/`, id: "okta" },
  { match: `${PYPI}okta`, id: "okta" },
  { match: `${NPM}firebase`, id: "firebase" },
  { match: `${NPM}firebase-admin`, id: "firebase" },
  { match: `${PYPI}firebase-admin`, id: "firebase" },
  { match: `${NPM}@workos-inc/`, id: "workos" },
  { match: `${NPM}@azure/msal-`, id: "microsoft-identity" },
  { match: `${NPM}@azure/identity`, id: "microsoft-identity" },
  { match: `${NPM}@azure/msal-node`, id: "microsoft-identity" },
  { match: `${PYPI}msal`, id: "microsoft-identity" },
  { match: `${PYPI}azure-identity`, id: "microsoft-identity" },
  { match: `${NPM}@microsoft/microsoft-graph-client`, id: "microsoft-graph" },
  { match: `${PYPI}msgraph-sdk`, id: "microsoft-graph" },
  { match: `${PYPI}msgraph-core`, id: "microsoft-graph" },
  { match: `${NPM}@octokit/`, id: "github" },
  { match: `${NPM}octokit`, id: "github" },
  { match: `${PYPI}pygithub`, id: "github" },
  // Monitoring and analytics
  { match: `${NPM}@sentry/`, id: "sentry" },
  { match: `${PYPI}sentry-sdk`, id: "sentry" },
  { match: `${NPM}posthog-node`, id: "posthog" },
  { match: `${NPM}posthog-js`, id: "posthog" },
  { match: `${PYPI}posthog`, id: "posthog" },
  { match: `${NPM}dd-trace`, id: "datadog" },
  { match: `${NPM}@datadog/`, id: "datadog" },
  { match: `${PYPI}ddtrace`, id: "datadog" },
  { match: `${PYPI}datadog`, id: "datadog" },
  { match: `${NPM}newrelic`, id: "new-relic" },
  { match: `${PYPI}newrelic`, id: "new-relic" },
  { match: `${NPM}@logtail/`, id: "logtail" },
  { match: `${NPM}@bugsnag/`, id: "bugsnag" },
  { match: `${PYPI}bugsnag`, id: "bugsnag" },
  { match: `${NPM}rollbar`, id: "rollbar" },
  { match: `${PYPI}rollbar`, id: "rollbar" },
  { match: `${NPM}@honeycombio/`, id: "honeycomb" },
  { match: `${NPM}mixpanel`, id: "mixpanel" },
  { match: `${PYPI}mixpanel`, id: "mixpanel" },
  { match: `${NPM}@amplitude/`, id: "amplitude" },
  { match: `${PYPI}amplitude-analytics`, id: "amplitude" },
  { match: `${NPM}@segment/`, id: "segment" },
  { match: `${NPM}@launchdarkly/`, id: "launchdarkly" },
  { match: `${NPM}launchdarkly-node-server-sdk`, id: "launchdarkly" },
  { match: `${PYPI}launchdarkly-server-sdk`, id: "launchdarkly" },
  { match: `${NPM}@opentelemetry/exporter-`, id: "opentelemetry" },
  { match: `${NPM}applicationinsights`, id: "application-insights" },
  { match: `${NPM}@azure/monitor-`, id: "azure-monitor" },
  { match: `${PYPI}azure-monitor-`, id: "azure-monitor" },
  { match: `${PYPI}opencensus-ext-azure`, id: "application-insights" },
  // Search and other hosted services
  { match: `${NPM}algoliasearch`, id: "algolia" },
  { match: `${NPM}@algolia/`, id: "algolia" },
  { match: `${PYPI}algoliasearch`, id: "algolia" },
  { match: `${NPM}meilisearch`, id: "meilisearch" },
  { match: `${PYPI}meilisearch`, id: "meilisearch" },
  { match: `${NPM}typesense`, id: "typesense" },
  { match: `${PYPI}typesense`, id: "typesense" },
  { match: `${NPM}contentful`, id: "contentful" },
  { match: `${PYPI}contentful`, id: "contentful" },
  { match: `${NPM}@sanity/`, id: "sanity" },
  { match: `${NPM}@shopify/`, id: "shopify" },
  { match: `${NPM}@hubspot/`, id: "hubspot" },
  { match: `${PYPI}hubspot-api-client`, id: "hubspot" },
  { match: `${NPM}jsforce`, id: "salesforce" },
  { match: `${PYPI}simple-salesforce`, id: "salesforce" },
  { match: `${NPM}@notionhq/`, id: "notion" },
  { match: `${PYPI}notion-client`, id: "notion" },
  { match: `${NPM}airtable`, id: "airtable" },
  { match: `${PYPI}pyairtable`, id: "airtable" },
  { match: `${NPM}@linear/`, id: "linear" },
  { match: `${NPM}cloudinary`, id: "cloudinary" },
  { match: `${PYPI}cloudinary`, id: "cloudinary" },
  { match: `${NPM}pusher`, id: "pusher" },
  { match: `${PYPI}pusher`, id: "pusher" },
  { match: `${NPM}ably`, id: "ably" },
  { match: `${PYPI}ably`, id: "ably" },
  { match: `${NPM}@trigger.dev/`, id: "trigger-dev" },
  { match: `${NPM}inngest`, id: "inngest" },
  { match: `${NPM}@googlemaps/`, id: "google-maps" },
  { match: `${PYPI}googlemaps`, id: "google-maps" },
  { match: `${NPM}@mapbox/`, id: "mapbox" },
  // Cloud services: AWS
  { match: `${NPM}@aws-sdk/client-`, id: "aws-", each: true },
  { match: `${NPM}@aws-sdk/lib-storage`, id: "aws-s3" },
  { match: `${NPM}@aws-sdk/s3-request-presigner`, id: "aws-s3" },
  { match: `${NPM}aws-sdk`, id: "aws" },
  { match: `${PYPI}boto3`, id: "aws" },
  { match: `${PYPI}aioboto3`, id: "aws" },
  // Cloud services: Azure
  { match: `${NPM}@azure/keyvault-`, id: "azure-key-vault" },
  { match: `${PYPI}azure-keyvault-`, id: "azure-key-vault" },
  { match: `${NPM}@azure/openai`, id: "azure-openai" },
  { match: `${NPM}@azure/ai-`, id: "azure-ai-", each: true },
  { match: `${PYPI}azure-ai-`, id: "azure-ai-", each: true },
  { match: `${NPM}@azure/communication-`, id: "azure-communication" },
  { match: `${PYPI}azure-communication-`, id: "azure-communication" },
  { match: `${NPM}@azure/app-configuration`, id: "azure-app-configuration" },
  { match: `${PYPI}azure-appconfiguration`, id: "azure-app-configuration" },
  { match: `${NPM}@azure/search-documents`, id: "azure-ai-search" },
  { match: `${PYPI}azure-search-documents`, id: "azure-ai-search" },
  { match: `${NPM}@azure/eventgrid`, id: "azure-event-grid" },
  { match: `${PYPI}azure-eventgrid`, id: "azure-event-grid" },
  { match: `${NPM}@azure/web-pubsub`, id: "azure-web-pubsub" },
  { match: `${PYPI}azure-messaging-webpubsubservice`, id: "azure-web-pubsub" },
  { match: `${NPM}@azure/arm-`, id: "azure-resource-manager" },
  { match: `${PYPI}azure-mgmt-`, id: "azure-resource-manager" },
  { match: `${NPM}@azure/cognitiveservices-`, id: "azure-cognitive-services" },
  { match: `${PYPI}azure-cognitiveservices-`, id: "azure-cognitive-services" },
  // Cloud services: Google, Cloudflare and others
  { match: `${NPM}@google-cloud/`, id: "google-cloud-", each: true },
  { match: `${PYPI}google-cloud-`, id: "google-cloud-", each: true },
  { match: `${NPM}googleapis`, id: "google-apis" },
  { match: `${PYPI}google-api-python-client`, id: "google-apis" },
  { match: `${NPM}cloudflare`, id: "cloudflare" },
  { match: `${PYPI}cloudflare`, id: "cloudflare" },
  { match: `${NPM}@netlify/`, id: "netlify" },
  { match: `${NPM}@digitalocean/`, id: "digitalocean" },
  { match: `${PYPI}digitalocean`, id: "digitalocean" },
];

/** Datastore clients that look like SDK families above but are datastores: never an external. */
const DATASTORE_CLIENTS: readonly string[] = [
  `${NPM}@google-cloud/firestore`,
  `${NPM}@google-cloud/bigtable`,
  `${NPM}@google-cloud/spanner`,
  `${NPM}@google-cloud/datastore`,
  `${NPM}@google-cloud/storage`,
  `${NPM}@google-cloud/pubsub`,
  `${PYPI}google-cloud-firestore`,
  `${PYPI}google-cloud-bigtable`,
  `${PYPI}google-cloud-spanner`,
  `${PYPI}google-cloud-datastore`,
  `${PYPI}google-cloud-storage`,
  `${PYPI}google-cloud-pubsub`,
];

/**
 * The external a package is the client of, by id, or undefined when it isn't on the list. A package of a family that
 * has an id each is named by its part after the prefix.
 */
export function sdkExternal(purl: string): string | undefined {
  if (DATASTORE_CLIENTS.includes(purl)) return undefined;
  // The longest entry that matches, so `@azure/msal-node` and `@azure/msal-` agree.
  let best: Sdk | undefined;
  for (const sdk of SDKS) {
    if (!matches(sdk.match, purl)) continue;
    if (best === undefined || sdk.match.length > best.match.length) best = sdk;
  }
  if (best === undefined) return undefined;
  if (best.each !== true) return best.id;
  const rest = purl.slice(best.match.length);
  return `${best.id}${idOf(rest === "" ? purlParts(purl).name : rest, "sdk")}`;
}

/** A package matches an entry by its whole name, or when the entry ends where a name part ends. */
function matches(entry: string, purl: string): boolean {
  if (purl === entry) return true;
  return /[-/.]$/.test(entry) && purl.startsWith(entry);
}
