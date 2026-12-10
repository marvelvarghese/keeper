# --- Self-healing adoption ---
#
# When the platform state does not yet track the R2 bucket but Cloudflare
# already has one under this name (e.g. created in the dashboard under KF-A
# outcome 2, or state recovered onto a fresh backend), look the bucket up at
# plan time with the job's brokered credentials and import it.

data "external" "adopt_files_bucket" {
  program = ["bash", "-c", <<-EOT
    set -euo pipefail
    name="$(jq -r .name)"
    state_file="$(mktemp)"
    trap 'rm -f "$state_file"' EXIT
    code="$(curl -s -o "$state_file" -w '%%{http_code}' \
      -u "$TF_HTTP_USERNAME:$TF_HTTP_PASSWORD" "$TF_HTTP_ADDRESS" || echo 000)"
    if [ "$code" = "200" ] && jq -e \
        '[.resources[]? | select(.type == "cloudflare_r2_bucket" and .name == "files")] | length > 0' \
        "$state_file" >/dev/null 2>&1; then
      jq -n '{id: ""}'
      exit 0
    fi
    resp_file="$(mktemp)"
    trap 'rm -f "$state_file" "$resp_file"' EXIT
    api_code="$(curl -s -o "$resp_file" -w '%%{http_code}' --retry 3 \
      -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
      "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/r2/buckets/$name" || echo 000)"
    if [ "$api_code" = "200" ]; then
      jq -n --arg n "$name" '{id: $n}'
    else
      jq -n '{id: ""}'
    fi
  EOT
  ]
  query = {
    name = local.bucket_name
  }
}

import {
  for_each = toset(compact([data.external.adopt_files_bucket.result.id]))
  to       = cloudflare_r2_bucket.files
  id       = "${var.cloudflare_account_id}/${each.value}/default"
}
