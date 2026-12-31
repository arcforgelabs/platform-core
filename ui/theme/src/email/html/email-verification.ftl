<#import "template.ftl" as layout>
<#include "expiry.ftl">
<@layout.emailLayout title=msg("emailVerificationSubject") button=msg("arcButton.VERIFY_EMAIL") link=link note=msg("arcLinkExpires", arcExpiry(linkExpiration))>
</@layout.emailLayout>
