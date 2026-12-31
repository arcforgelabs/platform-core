<#ftl output_format="plainText">
<#-- The base text email, with the account name as the customer typed it
     (no " (<account ID>)" tail; see html/org-invite.ftl). -->
<#include "expiry.ftl">
<#assign account = organization.name?remove_ending(" (" + organization.alias + ")")>
<#if firstName?? && lastName??>
${msg("orgInviteBodyPersonalized", link, linkExpiration, realmName, account, arcExpiry(linkExpiration), firstName, lastName)}
<#else>
${msg("orgInviteBody", link, linkExpiration, realmName, account, arcExpiry(linkExpiration))}
</#if>
