# Real AI mode settings for the demo scripts (sourced, not run).
#
# If GJ_LIVE_API_KEY is set, in the environment or in a .env.live file at the repository root,
# the demo starts in Real AI mode: support, billing, research and the AI co-pilot think with a
# real model through Bifrost. See docs/live-ai.md.
#
#   GJ_LIVE_API_KEY   your API key (required for Real AI mode)
#   GJ_LIVE_MODEL     the model ID at the provider (default openai/gpt-oss-120b)
#   GJ_LIVE_BASE_URL  any OpenAI-compatible API (default Groq: https://api.groq.com/openai/v1)
#
# The key is passed to the container by name (-e GJ_LIVE_API_KEY), so it never appears on a
# command line or in a file inside the image.

live_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ -z "${GJ_LIVE_API_KEY:-}" ] && [ -f "$live_root/.env.live" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$live_root/.env.live"
  set +a
fi

LIVE_ARGS=()
LIVE_NOTE="off (scripted agents and co-pilot; set GJ_LIVE_API_KEY for a real model, see docs/live-ai.md)"
if [ -n "${GJ_LIVE_API_KEY:-}" ]; then
  export GJ_LIVE_API_KEY
  export GJ_LIVE_MODEL="${GJ_LIVE_MODEL:-openai/gpt-oss-120b}"
  export GJ_LIVE_BASE_URL="${GJ_LIVE_BASE_URL:-https://api.groq.com/openai/v1}"
  LIVE_ARGS=(-e GJ_LIVE_API_KEY -e GJ_LIVE_MODEL -e GJ_LIVE_BASE_URL -e "GJ_LIVE_AGENT_MODEL=live/${GJ_LIVE_MODEL}")
  LIVE_NOTE="ON: support, billing, research and the co-pilot think with live/${GJ_LIVE_MODEL} (${GJ_LIVE_BASE_URL})"
fi
