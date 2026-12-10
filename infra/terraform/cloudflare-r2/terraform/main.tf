terraform {
  required_version = ">= 1.15.0"

  # State lives on the platform (SB1): the runner exports TF_HTTP_* per job.
  backend "http" {}

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.30"
    }
    external = {
      source  = "hashicorp/external"
      version = "~> 2.3"
    }
  }
}

# --- Providers ---

# Authenticates via the CLOUDFLARE_API_TOKEN env var (brokered per run).
provider "cloudflare" {}

# --- Variables (standard Orun parameters) ---

variable "cloudflare_account_id" {
  type        = string
  sensitive   = true
  default     = ""
  description = "Cloudflare account ID (from CLOUDFLARE_ACCOUNT_ID env var)"
}

variable "orgName" {
  type    = string
  default = "sourceplane"
}

variable "owner" {
  type    = string
  default = "sourceplane"
}

variable "repo" {
  type    = string
  default = "keeper"
}

variable "namespace" {
  type    = string
  default = "sourceplane"
}

variable "namespacePrefix" {
  type    = string
  default = ""
}

variable "lane" {
  type    = string
  default = "verify"
}

variable "environment" {
  type    = string
  default = "stage"
}

variable "component" {
  type    = string
  default = "cloudflare-r2"
}

variable "stackName" {
  type    = string
  default = "cloudflare-r2"
}

variable "terraformDir" {
  type    = string
  default = "terraform"
}

variable "terraformVersion" {
  type    = string
  default = "1.15.3"
}

# --- The files bucket ---

locals {
  bucket_name = "${var.repo}-files-${var.environment}"
}

resource "cloudflare_r2_bucket" "files" {
  account_id = var.cloudflare_account_id
  name       = local.bucket_name
}

# --- Wiring manifest (via orun secrets) ---
#
# Published as WIRING_CLOUDFLARE_R2 on the project/{{env}} rung; pages-worker
# deploys read it back as WIRING_CLOUDFLARE_R2_<ENV> to render @@wiring(...)@@.

output "wiring" {
  description = "Wiring document for downstream deploy-time binding resolution (pushed to orun secrets)"
  value = jsonencode({
    files_bucket_name = cloudflare_r2_bucket.files.name
  })
}

# --- Outputs (non-secret) ---

output "files_bucket_name" {
  description = "Cloudflare R2 bucket name (the Workers R2 binding's bucket_name)"
  value       = cloudflare_r2_bucket.files.name
}
