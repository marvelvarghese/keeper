// Google's repository for Google's own things only: everything else is Maven
// Central's, so one name never has two sources.
pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("androidx.*")
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google\\.(android|firebase|testing|gms).*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("androidx.*")
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google\\.(android|firebase|testing|gms).*")
            }
        }
        mavenCentral()
    }
}
rootProject.name = "keeper"
include(":document", ":app")
