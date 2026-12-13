-- Contact details on the pick lists, shown when hovering an item's Manufacturer, Location,
-- Department, or Owner, and a service record's provider.
-- * calibration_providers: a point of contact, and an outside provider's address.
-- * manufacturers: the service department's phone, email, and address.
-- * owners: email and department (an owner linked to a user account uses the account's).
-- * departments: a point of contact, one of the owners.
-- * locations and users: the department they belong to.
ALTER TABLE calibration_providers ADD contact_name NVARCHAR(MAX) NULL, email NVARCHAR(MAX) NULL, address NVARCHAR(MAX) NULL;
ALTER TABLE manufacturers ADD phone NVARCHAR(MAX) NULL, email NVARCHAR(MAX) NULL, address NVARCHAR(MAX) NULL;
ALTER TABLE owners ADD email NVARCHAR(MAX) NULL;
ALTER TABLE owners ADD department_id BIGINT NULL
    CONSTRAINT fk_owners_department_id FOREIGN KEY REFERENCES departments (id);
ALTER TABLE departments ADD contact_owner_id BIGINT NULL
    CONSTRAINT fk_departments_contact_owner_id FOREIGN KEY REFERENCES owners (id);
ALTER TABLE locations ADD department_id BIGINT NULL
    CONSTRAINT fk_locations_department_id FOREIGN KEY REFERENCES departments (id);
ALTER TABLE users ADD department_id BIGINT NULL
    CONSTRAINT fk_users_department_id FOREIGN KEY REFERENCES departments (id);
