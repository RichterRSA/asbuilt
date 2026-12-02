import { hostMatches } from "../scan/detect.ts";

/**
 * The hosts the services on the SDK list (see sdks.ts), and Business Central, answer on, by the external's id. A host
 * the code calls that is one of these is that service's: it joins the external its SDK made, or makes one with the
 * service's id, instead of an external of its own. `*.example.com` matches any name ending `.example.com`.
 */
const HOSTS: Record<string, readonly string[]> = {
  airtable: ["api.airtable.com"],
  anthropic: ["api.anthropic.com"],
  auth0: ["*.auth0.com"],
  "azure-cognitive-services": [
    "cognitiveservices.azure.com",
    "*.cognitiveservices.azure.com",
    "*.api.cognitive.microsoft.com",
  ],
  "azure-openai": ["*.openai.azure.com"],
  // Not an SDK on the list, but the same id an AL app's draft gives the product.
  "business-central": ["api.businesscentral.dynamics.com", "*.businesscentral.dynamics.com"],
  cloudinary: ["api.cloudinary.com"],
  cohere: ["api.cohere.ai", "api.cohere.com"],
  deepgram: ["api.deepgram.com"],
  discord: ["discord.com"],
  elevenlabs: ["api.elevenlabs.io"],
  github: ["api.github.com"],
  "google-maps": ["maps.googleapis.com"],
  groq: ["api.groq.com"],
  hubspot: ["api.hubapi.com"],
  "hugging-face": ["huggingface.co", "api-inference.huggingface.co"],
  linear: ["api.linear.app"],
  mailgun: ["api.mailgun.net", "api.eu.mailgun.net"],
  mapbox: ["api.mapbox.com"],
  "microsoft-graph": ["graph.microsoft.com"],
  "microsoft-identity": ["login.microsoftonline.com", "login.microsoft.com", "login.windows.net"],
  mistral: ["api.mistral.ai"],
  notion: ["api.notion.com"],
  okta: ["*.okta.com"],
  openai: ["api.openai.com"],
  paypal: ["api.paypal.com", "api-m.paypal.com", "api.sandbox.paypal.com", "api-m.sandbox.paypal.com"],
  pinecone: ["*.pinecone.io"],
  posthog: ["*.posthog.com"],
  postmark: ["api.postmarkapp.com"],
  replicate: ["api.replicate.com"],
  resend: ["api.resend.com"],
  sendgrid: ["api.sendgrid.com"],
  sentry: ["sentry.io", "*.sentry.io"],
  shopify: ["*.myshopify.com"],
  slack: ["slack.com", "*.slack.com"],
  stripe: ["api.stripe.com"],
  twilio: ["api.twilio.com", "*.twilio.com"],
};

/** The id of the service on the SDK list that answers on a host, or undefined. */
export function sdkForHost(host: string): string | undefined {
  const name = host.toLowerCase();
  for (const [id, hints] of Object.entries(HOSTS)) {
    if (hints.some((hint) => hostMatches(hint, name))) return id;
  }
  return undefined;
}
