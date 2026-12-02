CREATE INDEX `photos_car_key_position_idx` ON `photos` (`car_key`, `position`);
--> statement-breakpoint
CREATE INDEX `videos_car_key_idx` ON `videos` (`car_key`);
--> statement-breakpoint
CREATE INDEX `links_car_key_idx` ON `links` (`car_key`);
--> statement-breakpoint
CREATE INDEX `targets_month_text_idx` ON `targets` (`month`, `text`);
