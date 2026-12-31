<#import "template.ftl" as layout>
<#include "expiry.ftl">
<#-- Keycloak needs a unique organisation name, so the stored name ends with
     " (<account ID>)". The email shows only the name the customer typed. -->
<#assign account = organization.name?remove_ending(" (" + organization.alias + ")")>
<@layout.emailLayout title=msg("arcOrgInviteTitle", account) button=msg("arcButton.orgInvite") link=link note=msg("arcLinkExpires", arcExpiry(linkExpiration))>
</@layout.emailLayout>
