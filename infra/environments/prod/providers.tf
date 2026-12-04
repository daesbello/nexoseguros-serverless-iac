# Archivo: environments/prod/providers.tf
# Región principal y región de recuperación ante desastres (DR).
provider "aws" {
  region = var.region
  default_tags {
    tags = local.common_tags
  }
}

provider "aws" {
  alias  = "dr"
  region = var.region_dr
  default_tags {
    tags = local.common_tags
  }
}
