# Audit Ready privacy policy

Last updated: 27 November 2026

Audit Ready is a Forge app for Jira. It checks whether a change record holds the evidence an auditor will ask for. This page explains what data the app touches and what it keeps.

## What the app reads

When you open a work item, the Audit Ready space page, or ask the Audit Ready agent about a record, the app reads that work item from your Jira site: its fields, description, links, attachments count, comment count, approvals and status history. It reads this to run its checks and show you the result.

This data is processed in memory for that request and is not stored by the app.

## What the app stores

The app stores one thing: the policy for each space, which is the list of checks an administrator has switched off. This is kept in Atlassian Forge hosted storage, inside Atlassian's infrastructure, and contains no personal data.

The app does not store work item content, user names, account IDs, email addresses or approval records.

## What the app writes to your site

- When you choose **Post evidence summary**, the app adds a comment to that work item with the check results.
- When you choose **Create sample changes**, the app creates three demonstration work items in that space.

Both happen only when a user asks for them, and the result stays in your Jira site.

## Where data goes

Audit Ready runs entirely on Atlassian Forge. It makes no network requests to any service outside Atlassian, uses no third-party analytics, and does not send your data to the developer.

Atlassian keeps operational logs for Forge apps. The app logs errors so that faults can be diagnosed. These logs can include the key of the work item involved and the error text returned by Jira.

## Removing your data

The stored space policies belong to the app's installation on your site. After you uninstall the app, Atlassian deletes that storage under its Forge data retention rules. Comments and work items the app created at your request are part of your Jira site and remain until you delete them.

## Contact

Questions about this policy or the app: open an issue on the project's GitHub repository.
