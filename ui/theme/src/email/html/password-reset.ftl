<#import "template.ftl" as layout>
<#include "expiry.ftl">
<@layout.emailLayout title=msg("passwordResetSubject") button=msg("arcButton.UPDATE_PASSWORD") link=link note=msg("arcLinkExpires", arcExpiry(linkExpiration))>
</@layout.emailLayout>
