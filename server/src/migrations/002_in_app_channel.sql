-- A student who has logged in to the app is always reachable in the app. 'app' = in-app message.
alter table notifications drop constraint notifications_channel_check;
alter table notifications add constraint notifications_channel_check check (channel in ('whatsapp','sms','email','app'));
